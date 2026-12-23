import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand-in for e-Boekhouden's API on a loopback port, shaped by its OpenAPI v1: a session from an
 * API token, then bearer calls on the routes the integration sends to. It keeps what it was asked,
 * so a test reads the exact requests, and it can be told to answer a write with a server error or
 * to end sessions early.
 */
export type StandInRequest = {
  method: string;
  path: string;
  query: Record<string, string>;
  authorization: string | undefined;
  body: unknown;
};

export type EboekhoudenStandIn = {
  url: string;
  requests: StandInRequest[];
  /** Sessions started so far, by the token each was given. */
  sessions: string[];
  /** Records by resource path, such as `/v1/relation`, that a read answers. */
  records: Record<string, Record<string, unknown>[]>;
  /** Make the next write answer with this status without keeping it, or `reset` to hang up. */
  failNextWrite: (status: number | "hang-up", code?: string) => void;
  /** Answer the next read with this body, whatever it asks for. */
  answerNextRead: (body: unknown) => void;
  /** Answer every session start with this status and code, such as 429 or 403 SECURITY_004. */
  failSessions: (status: number, code: string) => void;
  /** End every session now, as e-Boekhouden does when one runs out. */
  endSessions: () => void;
  /** Seconds a new session says it lasts. */
  expiresIn: number;
  close: () => Promise<void>;
};

/** What a list gives of a record whose whole the API gives only by id (its OpenAPI v1). */
const LISTED: Record<string, readonly string[]> = {
  "/v1/relation": ["id", "type", "code", "note"],
  "/v1/member": ["id", "memberNumber", "name"],
  "/v1/mutation": ["id", "type", "date", "invoiceNumber", "ledgerId", "amount", "entryNumber"],
};
/** Lists with a path of their own beside a resource's records. */
const OWN_LISTS = [
  "/v1/administration/linked",
  "/v1/ledger/balances",
  "/v1/mutation/invoice/outstanding",
  "/v1/product/groups",
];

const records = (): EboekhoudenStandIn["records"] => ({
  "/v1/administration/linked": [{ guid: "invented-guid-1", company: "Invented Holding BV" }],
  "/v1/ledger": [
    { id: 1, code: "1000", description: "Kas", category: "FIN" },
    { id: 2, code: "1010", description: "Bank", category: "FIN" },
    { id: 3, code: "1300", description: "Debiteuren", category: "DEB" },
    { id: 4, code: "1600", description: "Crediteuren", category: "CRED" },
    { id: 5, code: "8000", description: "Omzet", category: "VW" },
    { id: 6, code: "4400", description: "Kantoorkosten", category: "VW" },
  ],
  "/v1/ledger/balances": [
    { code: "1010", type: "FIN", balance: 2500.5 },
    { code: "8000", type: "VW", balance: -1210 },
  ],
  "/v1/mutation": [
    {
      id: 41,
      type: "2",
      date: "2026-03-14",
      invoiceNumber: "F-41",
      ledgerId: 3,
      amount: 1464.1,
      entryNumber: "41",
      relationId: 1,
      inExVat: "EX",
      rows: [{ ledgerId: 5, vatCode: "HOOG_VERK_21", vatAmount: 254.1, amount: 1210 }],
      vat: [{ vatCode: "HOOG_VERK_21", amount: 254.1 }],
    },
  ],
  "/v1/mutation/invoice/outstanding": [
    { mutationId: 41, invoiceNumber: "F-41", relationId: 1, credDeb: "D", outstandingAmount: 0.1 },
    { mutationId: 42, invoiceNumber: "F-42", relationId: 1, credDeb: "D", outstandingAmount: 0.2 },
    { mutationId: 43, invoiceNumber: "I-9", relationId: 2, credDeb: "C", outstandingAmount: 75 },
  ],
  "/v1/costcenter": [{ id: 5, description: "Marketing", active: true }],
  "/v1/invoice": [
    { id: 61, invoiceNumber: "F-61", relationId: 1, date: "2026-03-20", totalAmount: 121 },
  ],
  "/v1/relation": [
    { id: 1, type: "B", code: "R-1", name: "Invented Klant BV", city: "Utrecht" },
    { id: 2, type: "P", code: "R-2", name: "Invented Leverancier", city: "Delft" },
  ],
  "/v1/product": [{ id: 7, code: "P-7", description: "Consult uur", priceExcl: 95 }],
  "/v1/product/groups": [{ id: 3, code: "UREN", description: "Uren" }],
  "/v1/member": [{ id: 9, memberNumber: "M-9", name: "Invented Lid", city: "Ede" }],
  "/v1/unit": [{ id: 2, singular: "uur", plural: "uren" }],
  "/v1/invoicetemplate": [{ id: 11, name: "Standaard", active: true, type: "E" }],
  "/v1/emailtemplate": [{ id: 12, name: "Factuurmail", useInvoice: true }],
});

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function startEboekhoudenStandIn(options: {
  apiToken: string;
}): Promise<EboekhoudenStandIn> {
  const live = new Set<string>();
  let nextId = 100;
  let failure: { status: number | "hang-up"; code?: string } | undefined;
  let nextRead: { body: unknown } | undefined;
  let sessionFailure: { status: number; code: string } | undefined;
  const standIn: EboekhoudenStandIn = {
    url: "",
    requests: [],
    sessions: [],
    records: records(),
    failNextWrite: (status, code) => {
      failure = { status, ...(code ? { code } : {}) };
    },
    answerNextRead: (body) => {
      nextRead = { body };
    },
    failSessions: (status, code) => {
      sessionFailure = { status, code };
    },
    endSessions: () => live.clear(),
    expiresIn: 3600,
    close: () => Promise.resolve(),
  };
  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const body = await readBody(request);
      const method = request.method ?? "GET";
      standIn.requests.push({
        method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        authorization: request.headers.authorization,
        body,
      });
      const send = (status: number, payload?: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(payload === undefined ? "" : JSON.stringify(payload));
      };
      if (method === "POST" && url.pathname === "/v1/session") {
        if (sessionFailure)
          return send(sessionFailure.status, {
            Code: sessionFailure.code,
            Title: "Standing failure.",
          });
        const given = (body as { accessToken?: string } | undefined)?.accessToken;
        if (given !== options.apiToken)
          return send(400, { Code: "API_SESSION_005", Title: "Access token is invalid." });
        const session = `session-${standIn.sessions.length + 1}-invented`;
        standIn.sessions.push(given);
        live.add(session);
        return send(200, { token: session, expiresIn: standIn.expiresIn });
      }
      const bearer = request.headers.authorization?.replace(/^Bearer /, "");
      if (!bearer || !live.has(bearer))
        return send(401, { Code: "SECURITY_010", Title: "Session expired." });
      if (method === "DELETE" && url.pathname === "/v1/session") {
        live.delete(bearer);
        return send(200, {});
      }
      if (method === "GET" && nextRead) {
        const { body: answer } = nextRead;
        nextRead = undefined;
        return send(200, answer);
      }
      if (method === "GET" && url.pathname === "/v1/administration")
        return send(400, { Code: "EP_001", Title: "Not an accountant." });
      if (method !== "GET" && failure !== undefined) {
        const next = failure;
        failure = undefined;
        if (next.status === "hang-up") return response.destroy();
        return send(next.status, {
          ...(next.code ? { Code: next.code } : {}),
          Title: "Standing failure.",
        });
      }
      const [, , resource, id, part] = url.pathname.split("/");
      const own = OWN_LISTS.includes(url.pathname);
      const base = own ? url.pathname : `/v1/${resource}`;
      const list = standIn.records[base] ?? [];
      // A relation's note echoes both tokens, as a careless record could, so a test sees redaction at work.
      const kept = (entry: Record<string, unknown>) =>
        base === "/v1/relation" ? { ...entry, note: `${options.apiToken} ${bearer}` } : entry;
      if (method === "GET" && part === "balance") {
        const { code } = standIn.records["/v1/ledger"]?.find((one) => String(one.id) === id) ?? {};
        const found = standIn.records["/v1/ledger/balances"]?.find((one) => one.code === code);
        return found ? send(200, found) : send(404, { Title: "Not found." });
      }
      if (method === "GET" && id && !own) {
        const found = list.find((entry) => String(entry.id) === id);
        return found ? send(200, kept(found)) : send(404, { Title: "Not found." });
      }
      if (method === "GET") {
        const side = url.searchParams.get("credDeb");
        const from = Number(url.searchParams.get("offset") ?? 0);
        const listed = LISTED[base];
        const items = list
          .filter((entry) => side === null || entry.credDeb === side)
          .slice(from, from + Number(url.searchParams.get("limit") ?? 100))
          .map((entry) => {
            const { credDeb: _side, ...given } = kept(entry);
            return listed
              ? Object.fromEntries(Object.entries(given).filter(([name]) => listed.includes(name)))
              : given;
          });
        // As the API says it: the number retrieved in this answer, never the whole list's.
        return send(200, { items, count: items.length });
      }
      if (method === "POST") {
        const created = { id: nextId++, ...(body as object) };
        list.push(created);
        standIn.records[base] = list;
        return send(201, { id: created.id });
      }
      if (method === "PATCH") {
        const found = list.find((entry) => String(entry.id) === id);
        if (!found) return send(404, { Title: "Not found." });
        Object.assign(found, body);
        return send(200, {});
      }
      if (method === "DELETE") {
        standIn.records[base] = list.filter((entry) => String(entry.id) !== id);
        return send(200, {});
      }
      return send(404, {});
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  standIn.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  standIn.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return standIn;
}
