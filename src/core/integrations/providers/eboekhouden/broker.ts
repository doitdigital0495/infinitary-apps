import type { BrokerInput, SecretBroker } from "../../../secrets/brokers";
import { canonical, sha256 } from "../../../secrets/custody";
import { REDACTED } from "../../secrets";
import {
  EBOEKHOUDEN_REMOVE_RECORDS,
  EBOEKHOUDEN_RESOURCES,
  EBOEKHOUDEN_WRITE_PATHS,
  EBOEKHOUDEN_WRITE_RECORDS,
  type EboekhoudenResource,
} from "./openapi";

/**
 * e-Boekhouden's Secrets broker (docs/integrations.md, "e-Boekhouden"):
 * - Declares `signIn: true`, so a use of the hidden API token asks nothing; connecting the row in
 *   Settings is the consent.
 * - Trades the API token for a session token (`POST /v1/session`) inside the protected owner and
 *   keeps that token in memory only. It is renewed before its hour ends and ended with
 *   `DELETE /v1/session` when the row goes. Neither token leaves `run`: both are replaced in
 *   everything `run` returns.
 * - Sends only to `https://api.e-boekhouden.nl` (an unpackaged test run may name a loopback
 *   stand-in), only on the 37 routes of the OpenAPI v1 description, and refuses every redirect.
 */

export const EBOEKHOUDEN_BROKER = "eboekhouden-api";
export const EBOEKHOUDEN_API_URL = "https://api.e-boekhouden.nl";
const REQUEST_TIMEOUT_MS = 30_000;
/** A session is renewed this long before the hour e-Boekhouden gives it ends. */
const RENEW_BEFORE_MS = 5 * 60_000;
// i18n-exempt: the source name e-Boekhouden's API logs beside each session
const SESSION_SOURCE = "Infinitary";

const ID = "-?\\d{1,10}";

function pathPattern(template: string): RegExp {
  return new RegExp(`^${template.replace("{id}", ID)}$`);
}

type Route = { method: "GET" | "POST" | "PATCH" | "DELETE"; pattern: RegExp };

/** The 23 GET routes, the 12 POST and PATCH routes and the 2 DELETE routes. */
const ROUTES: readonly Route[] = [
  ...Object.values<EboekhoudenResource>(EBOEKHOUDEN_RESOURCES).flatMap((resource) => {
    const paths: string[] = [resource.list];
    if (resource.item) paths.push(resource.item);
    return paths.map((path) => ({ method: "GET" as const, pattern: pathPattern(path) }));
  }),
  ...EBOEKHOUDEN_WRITE_RECORDS.map((record) => ({
    method: "POST" as const,
    pattern: pathPattern(EBOEKHOUDEN_WRITE_PATHS[record]),
  })),
  ...EBOEKHOUDEN_WRITE_RECORDS.filter(
    (record) => record !== "mutation" && record !== "invoice",
  ).map((record) => ({
    method: "PATCH" as const,
    pattern: pathPattern(`${EBOEKHOUDEN_WRITE_PATHS[record]}/{id}`),
  })),
  ...EBOEKHOUDEN_REMOVE_RECORDS.map((record) => ({
    method: "DELETE" as const,
    pattern: pathPattern(`${EBOEKHOUDEN_WRITE_PATHS[record]}/{id}`),
  })),
];

/**
 * Whether the broker sends this method and path at all. Any other route, a path that climbs out of
 * its place or one with an escaped slash is refused before a secret is opened.
 */
export function isAllowedEboekhoudenRoute(method: string, path: string): boolean {
  if (!path.startsWith("/") || path.includes("..") || /%2f|%5c|\\|\?|#/i.test(path)) return false;
  return ROUTES.some((route) => route.method === method && route.pattern.test(path));
}

/** How many routes the broker sends to, for the test that holds it to the description's 37. */
export const EBOEKHOUDEN_ROUTE_COUNT = ROUTES.length;

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

/** Whether `raw` is e-Boekhouden's API, or, only when a test composition allows it, a loopback stand-in. */
export function isAllowedEboekhoudenBaseUrl(raw: string, allowLoopback = false): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (parsed.pathname !== "/" && parsed.pathname !== "") return false;
  if (parsed.origin === EBOEKHOUDEN_API_URL) return true;
  return allowLoopback && parsed.protocol === "http:" && isLoopbackHost(parsed.hostname);
}

/** What the broker answers: `sent` says whether a request left, so a refusal before it is known from one after. */
export type EboekhoudenBrokerResponse = {
  /** `session` when the token could not be traded for a session; `request` otherwise. */
  stage: "session" | "request";
  status: number;
  ok: boolean;
  body: unknown;
  sent: boolean;
  /** The request left and no answer came: a timeout or a dropped connection, so what happened there is not known. */
  noAnswer?: true;
};

type Request = {
  keyRef: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
  /** Start a session even when one is kept: how Connect finds out whether a token works. */
  fresh?: true;
};

type Parsed = { kind: "request"; request: Request } | { kind: "end"; keyRef: string };

function parseInput(input: BrokerInput): Parsed | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const obj = input as Record<string, BrokerInput>;
  const { keyRef } = obj;
  if (typeof keyRef !== "string" || !keyRef.trim()) return undefined;
  if (obj.end === true) return { kind: "end", keyRef };
  const { method, path } = obj;
  if (
    (method !== "GET" && method !== "POST" && method !== "PATCH" && method !== "DELETE") ||
    typeof path !== "string" ||
    !isAllowedEboekhoudenRoute(method, path)
  )
    return undefined;
  let query: Record<string, string> | undefined;
  if (obj.query !== undefined) {
    if (!obj.query || typeof obj.query !== "object" || Array.isArray(obj.query)) return undefined;
    query = {};
    for (const [name, value] of Object.entries(obj.query)) {
      if (typeof value !== "string") return undefined;
      query[name] = value;
    }
  }
  let body: Record<string, unknown> | undefined;
  if (obj.body !== undefined) {
    if (
      (method !== "POST" && method !== "PATCH") ||
      !obj.body ||
      typeof obj.body !== "object" ||
      Array.isArray(obj.body)
    )
      return undefined;
    body = obj.body as Record<string, unknown>;
  }
  return {
    kind: "request",
    request: {
      keyRef,
      method,
      path,
      ...(query ? { query } : {}),
      ...(body ? { body } : {}),
      ...(obj.fresh === true ? { fresh: true as const } : {}),
    },
  };
}

type Session = { token: string; renewAt: number };

/** `text` with every secret in `secrets` replaced, longest first so one that holds another goes whole. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of [...secrets].filter((s) => s.length > 0).sort((a, b) => b.length - a.length))
    out = out.split(secret).join(REDACTED);
  return out;
}

export function eboekhoudenSecretBroker(
  options: {
    baseUrl?: string;
    /** Test-only composition flag permitting an `http://127.0.0.1` stand-in. */
    allowLoopbackBaseUrl?: boolean;
    fetch?: typeof fetch;
    now?: () => number;
  } = {},
): SecretBroker {
  const base = (options.baseUrl ?? EBOEKHOUDEN_API_URL).replace(/\/+$/, "");
  const allowLoopback = options.allowLoopbackBaseUrl === true;
  if (!isAllowedEboekhoudenBaseUrl(base, allowLoopback)) {
    throw new Error("The e-Boekhouden broker's destination must be https://api.e-boekhouden.nl.");
  }
  const origin = new URL(base).origin;
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  /** One session per kept token, in this process's memory only; never saved or returned. */
  const sessions = new Map<string, Session>();
  const starting = new Map<string, Promise<Session | EboekhoudenBrokerResponse>>();

  async function call(
    method: string,
    path: string,
    init: { token?: string; body?: unknown; query?: Record<string, string> },
    secrets: readonly string[],
  ): Promise<
    | { response: Response; text: string }
    | { noAnswer: true }
    | { refused: "redirect"; status: number }
  > {
    const url = new URL(`${base}${path}`);
    if (url.origin !== origin) return { refused: "redirect", status: 0 };
    for (const [name, value] of Object.entries(init.query ?? {})) url.searchParams.set(name, value);
    const headers: Record<string, string> = { Accept: "application/json" };
    // i18n-exempt: HTTP Authorization header
    if (init.token) headers.Authorization = `Bearer ${init.token}`;
    const request: RequestInit = {
      method,
      headers,
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    };
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
      request.body = JSON.stringify(init.body);
    }
    try {
      const response = await send(url.href, request);
      if (response.redirected) return { refused: "redirect", status: response.status };
      return { response, text: redactSecrets(await response.text(), secrets) };
    } catch (error) {
      // `redirect: "error"` surfaces a redirect as a failed fetch, which is a refusal, not a lost answer.
      const cause = error instanceof Error ? `${error.message} ${String(error.cause ?? "")}` : "";
      if (/redirect/i.test(cause)) return { refused: "redirect", status: 0 };
      return { noAnswer: true };
    }
  }

  function parse(text: string): unknown {
    if (text.length === 0) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  async function startSession(
    keyRef: string,
    apiToken: string,
  ): Promise<Session | EboekhoudenBrokerResponse> {
    const answer = await call(
      "POST",
      "/v1/session",
      { body: { accessToken: apiToken, source: SESSION_SOURCE } },
      [apiToken],
    );
    if ("noAnswer" in answer)
      return { stage: "session", status: 0, ok: false, body: null, sent: true, noAnswer: true };
    if ("refused" in answer)
      return { stage: "session", status: answer.status, ok: false, body: null, sent: true };
    const { response, text } = answer;
    const parsed = parse(text) as { token?: unknown; expiresIn?: unknown } | null;
    if (!response.ok || !parsed || typeof parsed.token !== "string" || parsed.token.length === 0)
      return {
        stage: "session",
        status: response.status,
        ok: false,
        body: parse(text),
        sent: true,
      };
    const seconds = typeof parsed.expiresIn === "number" ? parsed.expiresIn : 3600;
    const lifetime = Math.max(0, Math.min(seconds, 3600)) * 1000;
    const session = { token: parsed.token, renewAt: now() + lifetime - RENEW_BEFORE_MS };
    sessions.set(keyRef, session);
    return session;
  }

  /** The kept session while it has time left, otherwise a new one; callers share one exchange. */
  function sessionFor(keyRef: string, apiToken: string, fresh: boolean) {
    const kept = sessions.get(keyRef);
    if (kept && !fresh && now() < kept.renewAt) return Promise.resolve(kept);
    const running = starting.get(keyRef);
    if (running) return running;
    const next = startSession(keyRef, apiToken).finally(() => starting.delete(keyRef));
    starting.set(keyRef, next);
    return next;
  }

  async function run(req: Request, apiToken: string): Promise<EboekhoudenBrokerResponse> {
    let usedKept = !req.fresh && sessions.has(req.keyRef);
    for (let attempt = 0; attempt < 2; attempt++) {
      const session = await sessionFor(req.keyRef, apiToken, req.fresh === true && attempt === 0);
      if (!("token" in session)) return session;
      const secrets = [apiToken, session.token];
      const answer = await call(
        req.method,
        req.path,
        { token: session.token, ...(req.body ? { body: req.body } : {}), query: req.query ?? {} },
        secrets,
      );
      if ("noAnswer" in answer)
        return { stage: "request", status: 0, ok: false, body: null, sent: true, noAnswer: true };
      if ("refused" in answer)
        return { stage: "request", status: answer.status, ok: false, body: null, sent: true };
      // A 401 means the session ended early and the request was not processed, so it is safe to
      // send again once on a new session; any other answer is final.
      if (answer.response.status === 401 && usedKept && attempt === 0) {
        sessions.delete(req.keyRef);
        usedKept = false;
        continue;
      }
      return {
        stage: "request",
        status: answer.response.status,
        ok: answer.response.ok,
        body: parse(answer.text),
        sent: true,
      };
    }
    return { stage: "request", status: 401, ok: false, body: null, sent: true };
  }

  async function end(keyRef: string, apiToken: string): Promise<EboekhoudenBrokerResponse> {
    const session = sessions.get(keyRef);
    sessions.delete(keyRef);
    if (!session) return { stage: "request", status: 200, ok: true, body: null, sent: false };
    const answer = await call("DELETE", "/v1/session", { token: session.token }, [
      apiToken,
      session.token,
    ]);
    if (!("response" in answer))
      return { stage: "request", status: 0, ok: false, body: null, sent: true };
    return {
      stage: "request",
      status: answer.response.status,
      ok: answer.response.ok,
      body: null,
      sent: true,
    };
  }

  return {
    id: EBOEKHOUDEN_BROKER,
    signIn: true,
    async prepare(input) {
      const parsed = parseInput(input);
      if (!parsed) return undefined;
      const read = parsed.kind === "request" && parsed.request.method === "GET";
      return {
        facts: {
          broker: EBOEKHOUDEN_BROKER,
          // i18n-exempt: internal Secrets broker label
          label: "e-Boekhouden",
          destination: origin,
          operation:
            parsed.kind === "end"
              ? // i18n-exempt: words served to the crew, which stay English
                "DELETE /v1/session"
              : `${parsed.request.method} ${parsed.request.path}`,
          inputDigest: sha256(canonical(input)),
          read: parsed.kind === "request" && read,
          // i18n-exempt: internal Secrets broker result description
          result: "e-Boekhouden API response",
          secrets: { token: parsed.kind === "end" ? parsed.keyRef : parsed.request.keyRef },
        },
        async run(values): Promise<EboekhoudenBrokerResponse> {
          const key = values.token;
          if (!key || key.length === 0) throw new Error("The e-Boekhouden API token is missing.");
          const apiToken = key.toString("utf8");
          return parsed.kind === "end"
            ? end(parsed.keyRef, apiToken)
            : run(parsed.request, apiToken);
        },
      };
    },
  };
}
