import { randomBytes, randomUUID } from "node:crypto";
import {
  EBOEKHOUDEN_DATA_FENCE,
  EBOEKHOUDEN_DATA_KEPT,
  EBOEKHOUDEN_NAME,
} from "@shared/eboekhouden";
import type { ForgeSignInState } from "@shared/forges";
import * as m from "@shared/i18n/messages.generated";
import { INTEGRATION_NAME_MAX } from "@shared/integrations";
import {
  type IntegrationAnswer,
  type IntegrationBinding,
  type IntegrationConnection,
  IntegrationOutcomeUnknown,
} from "../../binding";
import type { IntegrationKeys } from "../../secrets";
import { eboekhoudenActions, readNamed, writeNamed } from "./actions";
import {
  EBOEKHOUDEN_BROKER,
  type EboekhoudenBrokerResponse,
  eboekhoudenSecretBroker,
} from "./broker";
import { eboekhoudenSplits } from "./oldNames";
import {
  itemsOf,
  type Ledger,
  MAX_PAGE,
  type ReadMore,
  type Row,
  runRead,
  UnreadableAnswer,
} from "./reads";
import { type EboekhoudenRecord, EboekhoudenStore } from "./store";
import { writeRequest } from "./writes";

/**
 * e-Boekhouden as an Integrations kind (docs/integrations.md, "e-Boekhouden"): one row per
 * API token, kept as a hidden Secrets entry and spent only through the
 * `eboekhouden-api` broker, so no token or session token ever reaches this code.
 */

// i18n-exempt: the Secrets entry's name, kept with the entry
const KEY_LABEL = "e-Boekhouden API token";
/** The longest part of an answer the crew reads; a larger one asks for a page. */
const ANSWER_LIMIT = 400_000;
const ID_BASE = "eboekhouden";
/** How long the ledgers' names serve bookings and balances before they are read again. */
const LEDGERS_KEPT_MS = 5 * 60 * 1000;

export type EboekhoudenIntegrationOptions = {
  root: string;
  keys: IntegrationKeys;
  baseUrl: string;
  /** Test-only composition flag permitting a local HTTP loopback stand-in. */
  allowLoopbackBaseUrl?: boolean;
  changed: () => void;
  now?: () => number;
  fetch?: typeof fetch;
};

export type EboekhoudenIntegrationBinding = IntegrationBinding & {
  /**
   * Check a token, keep it and add a row for it (or, with `replace`,
   * give that row the new token). `nameFree` says whether another connection holds a name.
   */
  connect(
    token: Buffer,
    nameFree: (name: string) => boolean,
    replace?: string,
  ): Promise<{ id: string }>;
};

/** A read that ended without an answer, carrying what the crew reads. */
class ReadRefused extends Error {
  constructor(readonly answer: IntegrationAnswer) {
    super(answer.text);
  }
}

function refusal(text: string): IntegrationAnswer {
  return { text, refused: "refused" };
}

/** What e-Boekhouden said was wrong, in its own words, short enough to read. */
function apiWords(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const record = body as Record<string, unknown>;
  const title = record.title ?? record.Title;
  const message = record.message ?? record.Message;
  const code = record.code ?? record.Code;
  return [code, title, message]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(": ")
    .slice(0, 400);
}

function nextId(rows: readonly EboekhoudenRecord[]): string {
  const taken = new Set(rows.map((row) => row.id));
  if (!taken.has(ID_BASE)) return ID_BASE;
  for (let n = 2; n < 1000; n++) if (!taken.has(`${ID_BASE}-${n}`)) return `${ID_BASE}-${n}`;
  return `${ID_BASE}-${randomBytes(4).toString("hex")}`;
}

/** The default name, numbered while another row of this kind or any other connection holds it. */
function nextName(rows: readonly EboekhoudenRecord[], nameFree: (name: string) => boolean): string {
  const mine = new Set(rows.map((row) => row.name.trim().toLowerCase()));
  const free = (name: string) => !mine.has(name.toLowerCase()) && nameFree(name);
  if (free(EBOEKHOUDEN_NAME)) return EBOEKHOUDEN_NAME;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${EBOEKHOUDEN_NAME} ${n}`.slice(0, INTEGRATION_NAME_MAX);
    if (free(candidate)) return candidate;
  }
  return `${EBOEKHOUDEN_NAME} ${randomBytes(2).toString("hex")}`;
}

export function eboekhoudenIntegration(
  options: EboekhoudenIntegrationOptions,
): EboekhoudenIntegrationBinding {
  const store = new EboekhoudenStore(options.root);
  const now = options.now ?? Date.now;
  options.keys.registerBroker(
    eboekhoudenSecretBroker({
      baseUrl: options.baseUrl,
      ...(options.allowLoopbackBaseUrl ? { allowLoopbackBaseUrl: true } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      now,
    }),
  );
  const actions = eboekhoudenActions();
  const splits = eboekhoudenSplits();
  /** Each token's ledgers, in memory only and gone with the token (`LEDGERS_KEPT_MS`). */
  const ledgersKept = new Map<string, { at: number; ledgers: readonly Ledger[] }>();
  /** Rows being connected or removed, so two windows never change the rows together. */
  let lock: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(run: () => Promise<T>): Promise<T> => {
    const next = lock.then(run, run);
    lock = next.catch(() => undefined);
    return next;
  };

  async function use(
    keyRef: string,
    request:
      | {
          method: "GET" | "POST" | "PATCH" | "DELETE";
          path: string;
          query?: Record<string, string>;
          body?: Record<string, unknown>;
          fresh?: true;
        }
      | { end: true },
    reason: string,
  ): Promise<{ state: string; result?: EboekhoudenBrokerResponse }> {
    if (!options.keys.shown()) return { state: "unavailable" };
    const used = await options.keys.use({
      id: randomUUID(),
      broker: EBOEKHOUDEN_BROKER,
      reason,
      input: { keyRef, ...request } as never,
    });
    return {
      state: used.state,
      ...(used.state === "completed" && used.result
        ? { result: used.result as EboekhoudenBrokerResponse }
        : {}),
    };
  }

  function setHealth(id: string, health: ForgeSignInState): void {
    const rows = store.read();
    const row = rows.find((entry) => entry.id === id);
    if (!row || row.health === health) return;
    store.write(rows.map((entry) => (entry.id === id ? { ...entry, health } : entry)));
    options.changed();
  }

  /**
   * Whether e-Boekhouden refused the token itself. A rate limit, a server error, an administration
   * not activated or not reachable (SECURITY_004 to 006) and a trial's module limit (MODULE_*) say
   * nothing about the token, so the row keeps its health and the person reads e-Boekhouden's words.
   */
  function tokenRefused(response: EboekhoudenBrokerResponse): boolean {
    if (response.ok || response.noAnswer) return false;
    const body = response.body;
    const code =
      body && typeof body === "object"
        ? String(
            (body as Record<string, unknown>).code ?? (body as Record<string, unknown>).Code ?? "",
          )
        : "";
    if (/^(MODULE_|SECURITY_00[456])/.test(code)) return false;
    if (response.stage === "session") return [400, 401, 403].includes(response.status);
    // The token already started a session, so a 403 here is about the request (no permission for
    // the resource, a period the accountant closed) and leaves the row alone.
    return response.status === 401;
  }

  /** The health a response tells of, or none when it says nothing about the token. */
  function healthOf(response: EboekhoudenBrokerResponse): ForgeSignInState | undefined {
    if (response.ok) return "ok";
    if (tokenRefused(response)) return "needs_reauth";
    return response.noAnswer || response.status >= 500 ? "unavailable" : undefined;
  }

  async function connect(
    token: Buffer,
    nameFree: (name: string) => boolean,
    replace?: string,
  ): Promise<{ id: string }> {
    return exclusive(async () => {
      if (!options.keys.shown()) throw new Error(m.integrationsEboekhoudenErrorNoSecrets());
      const typed = token.toString("utf8").trim();
      if (typed.length === 0) throw new Error(m.integrationsEboekhoudenErrorTokenEmpty());
      const rows = store.read();
      const target = replace ? rows.find((row) => row.id === replace) : undefined;
      if (replace && !target) throw new Error(m.integrationsEboekhoudenErrorNotConnected());
      const copy = Buffer.from(typed, "utf8");
      let keyRef: string | undefined;
      try {
        keyRef = await options.keys.keepHidden({ label: KEY_LABEL, value: copy });
      } finally {
        copy.fill(0);
      }
      if (!keyRef) throw new Error(m.integrationsEboekhoudenErrorSecretsLocked());
      const keep = keyRef;
      const drop = () => options.keys.forgetHidden(keep).catch(() => false);
      // A token that reaches only some of the API still connects: the check is the session plus
      // one small read any token may make, not the administration list, which only accountants get.
      const { state, result } = await use(
        keep,
        { method: "GET", path: "/v1/ledger", query: { limit: "1" }, fresh: true },
        // i18n-exempt: internal broker audit reason
        "Check the e-Boekhouden API token",
      );
      if (state !== "completed" || !result) {
        await drop();
        throw new Error(
          state === "unavailable"
            ? m.integrationsEboekhoudenErrorSecretsLocked()
            : m.integrationsEboekhoudenErrorUnreachable(),
        );
      }
      if (!result.ok) {
        await drop();
        if (tokenRefused(result)) throw new Error(m.integrationsEboekhoudenErrorRejected());
        const words = apiWords(result.body);
        throw new Error(words || m.integrationsEboekhoudenErrorUnreachable());
      }
      const id = target?.id ?? nextId(rows);
      const next: EboekhoudenRecord = {
        id,
        name: target?.name ?? nextName(rows, nameFree),
        keyRef: keep,
        connectedAt: target?.connectedAt ?? now(),
        health: "ok",
      };
      store.write(target ? rows.map((row) => (row.id === id ? next : row)) : [...rows, next]);
      if (target) {
        // The old token's session ends where it began, then the old entry goes.
        await use(target.keyRef, { end: true }, "End the e-Boekhouden session of the old token");
        await options.keys.forgetHidden(target.keyRef).catch(() => false);
        ledgersKept.delete(target.keyRef);
      }
      options.changed();
      return { id };
    });
  }

  function sentWords(response: EboekhoudenBrokerResponse): string {
    const words = apiWords(response.body);
    return `e-Boekhouden answered ${response.status}${words ? `: ${words}` : ""}.`;
  }

  /** A read, or the answer of a change that went through, as the JSON e-Boekhouden gave. */
  function answerOf(body: unknown): IntegrationAnswer {
    // i18n-exempt: words served to the crew, which stay English
    const text = body === null || body === undefined ? "Done." : JSON.stringify(body, null, 2);
    if (text.length <= ANSWER_LIMIT) return { text };
    return {
      // i18n-exempt: words served to the crew, which stay English
      text: `${text.slice(0, ANSWER_LIMIT)}\n[Cut here: the answer is larger than ${ANSWER_LIMIT} characters. Read it again with limit and offset, or with filters.]`,
    };
  }

  /**
   * One call through the broker, as the JSON e-Boekhouden gave or what the crew reads instead. A
   * write that may have left and got no clear answer throws `IntegrationOutcomeUnknown`, so it is
   * never sent a second time on its own.
   */
  async function send(
    row: EboekhoudenRecord,
    request: {
      method: "GET" | "POST" | "PATCH" | "DELETE";
      path: string;
      query?: Record<string, string>;
      body?: Record<string, unknown>;
    },
    reason: string,
  ): Promise<{ body: unknown } | IntegrationAnswer> {
    const writes = request.method !== "GET";
    const { state, result } = await use(row.keyRef, request, reason);
    if (state === "unavailable")
      return refusal(
        // i18n-exempt: refusal served to the crew
        "e-Boekhouden's API token is kept in Secrets, which is locked or unavailable. Unlock it in Settings -> Secrets.",
      );
    if (state !== "completed" || !result) {
      if (writes && (state === "executing" || state === "unknown"))
        throw new IntegrationOutcomeUnknown(
          // i18n-exempt: refusal served to the crew
          "The change may have reached e-Boekhouden, but no answer came back. Read the record to see whether it was kept before you try again.",
        );
      return refusal(
        // i18n-exempt: refusal served to the crew
        `The call to e-Boekhouden did not run (${state}); nothing was sent.`,
      );
    }
    if (result.stage === "session" && !result.ok) {
      const health = healthOf(result);
      if (health) setHealth(row.id, health);
      if (result.noAnswer)
        // i18n-exempt: refusal served to the crew
        return refusal("e-Boekhouden did not answer the sign-in; nothing was sent. Try again.");
      return refusal(
        tokenRefused(result)
          ? // i18n-exempt: refusal served to the crew
            `e-Boekhouden refused the API token. ${sentWords(result)} Nothing was sent. Replace the token in Settings -> Integrations.`
          : // i18n-exempt: refusal served to the crew
            `e-Boekhouden would not start a session. ${sentWords(result)} Nothing was sent.`,
      );
    }
    if (result.noAnswer) {
      if (writes)
        throw new IntegrationOutcomeUnknown(
          // i18n-exempt: refusal served to the crew
          "The change may have reached e-Boekhouden, but no answer came back. Read the record to see whether it was kept before you try again.",
        );
      return refusal(
        // i18n-exempt: refusal served to the crew
        "e-Boekhouden did not answer. Try again.",
      );
    }
    if (result.ok) {
      setHealth(row.id, "ok");
      return { body: result.body };
    }
    if (tokenRefused(result)) setHealth(row.id, "needs_reauth");
    if (writes && result.status >= 500)
      throw new IntegrationOutcomeUnknown(
        // i18n-exempt: refusal served to the crew
        `e-Boekhouden answered ${result.status} to a change, so it may or may not have been kept. Read the record before you try again.`,
      );
    return {
      text: sentWords(result),
      refused: result.status === 400 || result.status === 422 ? "invalid" : "refused",
    };
  }

  /** What a read may ask e-Boekhouden for; a GET with no answer ends the whole read. */
  function readMore(row: EboekhoudenRecord): ReadMore {
    const get: ReadMore["get"] = async (path, query) => {
      const sent = await send(
        row,
        { method: "GET", path, ...(query ? { query } : {}) },
        "Read from e-Boekhouden",
      );
      if ("body" in sent) return sent.body;
      throw new ReadRefused(sent);
    };
    return {
      get,
      async ledgers(known) {
        const kept = ledgersKept.get(row.keyRef);
        if (kept && now() - kept.at < LEDGERS_KEPT_MS && known(kept.ledgers)) return kept.ledgers;
        const ledgers: Row[] = [];
        for (;;) {
          const page = itemsOf(
            await get("/v1/ledger", { limit: String(MAX_PAGE), offset: String(ledgers.length) }),
          );
          ledgers.push(...page);
          // The API's count is the page's own, so only a short page says the list ended.
          if (page.length < MAX_PAGE) break;
        }
        ledgersKept.set(row.keyRef, { at: now(), ledgers });
        return ledgers;
      },
    };
  }

  const binding: EboekhoudenIntegrationBinding = {
    kind: "eboekhouden",
    many: true,
    fence: EBOEKHOUDEN_DATA_FENCE,
    kept: EBOEKHOUDEN_DATA_KEPT,
    connect,

    saved: () => store.present(),

    connections(): IntegrationConnection[] {
      return store.read().map((row) => ({
        id: row.id,
        name: row.name,
        account: null,
        // The kept token's own entry, so a replaced token is a new identity with no standing yes.
        accountIdentity: row.keyRef,
        health: row.health,
        actions,
        splits,
      }));
    },

    async check(id) {
      const row = store.read().find((entry) => entry.id === id);
      if (!row) return;
      const { state, result } = await use(
        row.keyRef,
        { method: "GET", path: "/v1/ledger", query: { limit: "1" }, fresh: true },
        // i18n-exempt: internal broker audit reason
        "Check the e-Boekhouden API token",
      );
      const health = state === "completed" && result ? healthOf(result) : "unavailable";
      if (health) setHealth(row.id, health);
    },

    async remove(id) {
      await exclusive(async () => {
        const rows = store.read();
        const row = rows.find((entry) => entry.id === id);
        if (!row) return;
        // The row goes first, so a failed session end or key deletion never leaves a usable row.
        store.write(rows.filter((entry) => entry.id !== id));
        await use(row.keyRef, { end: true }, "End the e-Boekhouden session").catch(() => undefined);
        await options.keys.forgetHidden(row.keyRef).catch(() => false);
        ledgersKept.delete(row.keyRef);
        options.changed();
      });
    },

    async call(id, action, input) {
      const row = store.read().find((entry) => entry.id === id);
      if (!row)
        return refusal(
          // i18n-exempt: refusal served to the crew
          "This e-Boekhouden connection no longer exists.",
        );
      const read = readNamed(action);
      if (read) {
        try {
          return answerOf(await runRead(read, input as Row, readMore(row)));
        } catch (error) {
          if (error instanceof ReadRefused) return error.answer;
          if (error instanceof UnreadableAnswer) return refusal(error.message);
          throw error;
        }
      }
      const write = writeNamed(action);
      if (write) {
        // i18n-exempt: internal broker audit reason
        const reason = `${write.name} in e-Boekhouden`;
        try {
          const sent = await send(
            row,
            writeRequest(write, input as { id?: number; body?: Row }),
            reason,
          );
          return "body" in sent ? answerOf(sent.body) : sent;
        } finally {
          // A change with no clear answer may have been kept, so the names are read again then too.
          if (write.record === "ledger") ledgersKept.delete(row.keyRef);
        }
      }
      // i18n-exempt: words served to the crew, which stay English
      return { text: `Unknown e-Boekhouden action: ${action}`, refused: "invalid" };
    },
  };
  return binding;
}
