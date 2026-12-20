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
  /** Answer every session start with this status and code, such as 429 or 403 SECURITY_004. */
  failSessions: (status: number, code: string) => void;
  /** End every session now, as e-Boekhouden does when one runs out. */
  endSessions: () => void;
  /** Seconds a new session says it lasts. */
  expiresIn: number;
  close: () => Promise<void>;
};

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
  let sessionFailure: { status: number; code: string } | undefined;
  const standIn: EboekhoudenStandIn = {
    url: "",
    requests: [],
    sessions: [],
    records: {
      "/v1/ledger": [{ id: 1, code: "1000", description: "Kas" }],
      "/v1/relation": [{ id: 1, code: "R-1", name: "Invented Klant BV", city: "Utrecht" }],
      "/v1/costcenter": [{ id: 5, description: "Marketing", active: true }],
      "/v1/product": [{ id: 7, code: "P-7", description: "Consult uur" }],
    },
    failNextWrite: (status, code) => {
      failure = { status, ...(code ? { code } : {}) };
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
      const [, , resource, id] = url.pathname.split("/");
      const base = `/v1/${resource}`;
      const list = standIn.records[base] ?? [];
      // A relation's note echoes both tokens, as a careless record could, so a test sees redaction at work.
      if (method === "GET" && base === "/v1/relation")
        return send(200, {
          items: list.map((entry) => ({ ...entry, note: `${options.apiToken} ${bearer}` })),
          count: list.length,
        });
      if (method === "GET")
        return id
          ? send(200, list.find((entry) => String(entry.id) === id) ?? {})
          : send(200, { items: list, count: list.length });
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
