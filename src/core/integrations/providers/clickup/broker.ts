import { CLICKUP_API_URL } from "@shared/clickup";
import type { BrokerInput, SecretBroker } from "../../../secrets/brokers";
import { canonical, sha256 } from "../../../secrets/custody";
import { type ClickUpMethod, matchClickUpRoute } from "./routes";

/**
 * ClickUp Secrets broker (docs/integrations.md, "ClickUp"):
 * - Declares `signIn: true`, so a use of the hidden API token asks nothing:
 *   connecting the token in Settings is the consent.
 * - Sends only to `https://api.clickup.com` (an unpackaged test run may name a
 *   loopback stand-in at composition), only a route in `CLICKUP_ROUTES`, and
 *   refuses redirects, so the token never follows a redirect elsewhere.
 * - The token is the whole `Authorization` header and never leaves `run`.
 */

export const CLICKUP_BROKER = "clickup-api";
const REQUEST_TIMEOUT_MS = 30_000;
/** A file of 25 MB takes a slow connection longer than an ordinary request. */
const UPLOAD_TIMEOUT_MS = 180_000;
const METHODS: readonly string[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
/** ClickUp answers a rate limit with the second its allowance resets in `X-RateLimit-Reset`. */
const RATE_RESET_HEADER = "x-ratelimit-reset";

export type ClickUpBrokerResponse = {
  status: number;
  ok: boolean;
  body: unknown;
  /** Milliseconds until the minute's allowance resets, on a 429 that said when. */
  retryAfterMs?: number;
};

type ClickUpBrokerRequest = {
  keyRef: string;
  method: ClickUpMethod;
  /** After `/api`, without a query: `/v2/user`. */
  path: string;
  query?: [string, string][];
  body?: BrokerInput;
  /** The one file of an attachment's form, in place of a JSON body. */
  file?: { name: string; type: string; base64: string };
};

/** The field ClickUp's attachment route reads the file from. */
const FILE_FIELD = "attachment";
const FILE_ROUTE = "/v2/task/{task}/attachment";

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

/** The destination: ClickUp's API origin, or, only in a test composition, a loopback stand-in. */
export function isAllowedClickUpBaseUrl(raw: string, allowLoopback = false): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (parsed.pathname !== "/" && parsed.pathname !== "") return false;
  if (parsed.origin === CLICKUP_API_URL) return true;
  return allowLoopback && parsed.protocol === "http:" && isLoopbackHost(parsed.hostname);
}

function parseRequest(input: BrokerInput): ClickUpBrokerRequest | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const { keyRef, method, path, query, body, file } = input as Record<string, BrokerInput>;
  if (typeof keyRef !== "string" || !keyRef.trim()) return undefined;
  if (typeof method !== "string" || !isMethod(method) || typeof path !== "string") return undefined;
  const match = matchClickUpRoute(method, path);
  if (!match) return undefined;
  let pairs: [string, string][] | undefined;
  if (query !== undefined) {
    if (!Array.isArray(query)) return undefined;
    pairs = [];
    for (const pair of query) {
      if (!Array.isArray(pair) || pair.length !== 2) return undefined;
      const [key, value] = pair;
      if (typeof key !== "string" || typeof value !== "string") return undefined;
      pairs.push([key, value]);
    }
  }
  if (body !== undefined && method === "GET") return undefined;
  const takesFile = match.route.method === "POST" && match.route.template === FILE_ROUTE;
  if (takesFile !== (file !== undefined) || (file !== undefined && body !== undefined))
    return undefined;
  const { name, type, base64 } = (file ?? {}) as Record<string, BrokerInput>;
  if (
    file !== undefined &&
    (typeof name !== "string" || !name || typeof type !== "string" || typeof base64 !== "string")
  )
    return undefined;
  return {
    keyRef,
    method,
    path,
    ...(pairs ? { query: pairs } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(file !== undefined ? { file: file as ClickUpBrokerRequest["file"] } : {}),
  };
}

const isMethod = (value: string): value is ClickUpMethod => METHODS.includes(value);

export function clickUpSecretBroker(
  options: {
    baseUrl?: string;
    /** Test-only composition flag permitting an `http://127.0.0.1` stand-in. */
    allowLoopbackBaseUrl?: boolean;
    fetch?: typeof fetch;
    now?: () => number;
  } = {},
): SecretBroker {
  const base = (options.baseUrl ?? CLICKUP_API_URL).replace(/\/+$/, "");
  const allowLoopback = options.allowLoopbackBaseUrl === true;
  if (!isAllowedClickUpBaseUrl(base, allowLoopback)) {
    throw new Error("The ClickUp broker's destination must be https://api.clickup.com.");
  }
  const origin = new URL(base).origin;
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  return {
    id: CLICKUP_BROKER,
    signIn: true,
    async prepare(input) {
      const req = parseRequest(input);
      if (!req) return undefined;
      const url = new URL(`${base}/api${req.path}`);
      if (url.origin !== origin || url.username || url.password || url.hash) return undefined;
      // The URL parser collapses dot segments, which would turn a tag route into another route;
      // encoding a tag's characters changes the spelling, never the route.
      const sent = matchClickUpRoute(req.method, url.pathname.replace(/^\/api/, ""));
      if (sent?.route !== matchClickUpRoute(req.method, req.path)?.route) return undefined;
      for (const [key, value] of req.query ?? []) url.searchParams.append(key, value);
      return {
        facts: {
          broker: CLICKUP_BROKER,
          // i18n-exempt: internal Secrets broker label
          label: "ClickUp",
          destination: url.origin,
          operation: `${req.method} /api${req.path}`,
          inputDigest: sha256(
            canonical({
              url: url.href,
              method: req.method,
              body: req.body ?? null,
              ...(req.file
                ? { file: { name: req.file.name, sha256: sha256(req.file.base64) } }
                : {}),
            }),
          ),
          read: req.method === "GET",
          // i18n-exempt: internal Secrets broker result description
          result: "ClickUp API response",
          secrets: { key: req.keyRef },
        },
        async run(values): Promise<ClickUpBrokerResponse> {
          const key = values.key;
          if (!key || key.length === 0) throw new Error("ClickUp token unavailable.");
          const headers: Record<string, string> = {
            // ClickUp's personal tokens are the whole header, with no scheme word.
            // i18n-exempt: HTTP Authorization header
            Authorization: key.toString("utf8").trim(),
            Accept: "application/json",
          };
          const init: RequestInit = {
            method: req.method,
            headers,
            redirect: "error",
            credentials: "omit",
            signal: AbortSignal.timeout(req.file ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
          };
          if (req.body !== undefined) {
            headers["Content-Type"] = "application/json";
            init.body = JSON.stringify(req.body);
          }
          if (req.file) {
            // fetch writes the form's own Content-Type, with the boundary it chose.
            const form = new FormData();
            const bytes = new Uint8Array(Buffer.from(req.file.base64, "base64"));
            form.append(FILE_FIELD, new Blob([bytes], { type: req.file.type }), req.file.name);
            init.body = form;
          }
          const response = await send(url.href, init);
          if (response.redirected) throw new Error("Redirected credential request refused.");
          const text = await response.text();
          let body: unknown = null;
          if (text.length > 0) {
            try {
              body = JSON.parse(text);
            } catch {
              body = null;
            }
          }
          const reset = Number(response.headers.get(RATE_RESET_HEADER));
          const retryAfterMs =
            response.status === 429 && Number.isFinite(reset) && reset > 0
              ? Math.max(0, reset * 1000 - now())
              : undefined;
          return {
            status: response.status,
            ok: response.ok,
            body,
            ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          };
        },
      };
    },
  };
}
