import { createSign } from "node:crypto";
import type { BrokerInput, SecretBroker } from "../../../secrets/brokers";
import { canonical, sha256 } from "../../../secrets/custody";

/**
 * Enable Banking Secrets broker (docs/integrations.md, "Banks"):
 * - Declares `signIn: true` so uses of the hidden RSA key run without a
 *   Secrets approval card (linking the bank in Settings is the consent).
 * - Signs a 1-hour RS256 JWT inside the protected owner; the private key and
 *   JWT never leave `run`.
 * - Sends ONLY to `https://api.enablebanking.com` (or a loopback test fixture
 *   explicitly enabled at test composition) on a strict read/session allow-list.
 * - No payment path exists anywhere in code.
 */

export const ENABLE_BANKING_BROKER = "enable-banking";
export const ENABLE_BANKING_API_URL = "https://api.enablebanking.com";
const ENABLE_BANKING_JWT_TTL_SECONDS = 3600;
const REQUEST_TIMEOUT_MS = 30_000;

const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;

export type EnableBankingBrokerResponse = {
  status: number;
  ok: boolean;
  body: unknown;
};

export type EnableBankingDispatchExpect = {
  rowId: string;
  sessionId: string;
  accountUid: string;
};

type EnableBankingBrokerRequest = {
  keyRef: string;
  appId: string;
  method: "GET" | "POST" | "DELETE";
  path: string;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
  expect?: EnableBankingDispatchExpect;
};

/**
 * Strict allow-list of Enable Banking read-only and session-management routes.
 * Any other method or path (including any payment route or path traversal) is
 * refused before any secret is opened or any HTTP request is built.
 */
export function isAllowedEnableBankingRoute(method: string, path: string): boolean {
  if (!path.startsWith("/") || path.includes("..") || /%2f|%5c|\\/i.test(path)) return false;
  if (method === "GET" && path === "/aspsps") return true;
  if (method === "POST" && (path === "/auth" || path === "/sessions")) return true;
  const parts = path.slice(1).split("/");
  if (parts.length === 2 && parts[0] === "sessions" && SAFE_SEGMENT.test(parts[1] ?? "")) {
    return method === "GET" || method === "DELETE";
  }
  if (
    method === "GET" &&
    parts.length === 3 &&
    parts[0] === "accounts" &&
    SAFE_SEGMENT.test(parts[1] ?? "") &&
    (parts[2] === "details" || parts[2] === "balances" || parts[2] === "transactions")
  ) {
    return true;
  }
  return false;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

/**
 * Validates the Enable Banking destination origin: production is pinned to
 * `https://api.enablebanking.com`; only explicit test composition may point to
 * a local HTTP loopback fixture.
 */
export function isAllowedEnableBankingBaseUrl(raw: string, allowLoopback = false): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (parsed.pathname !== "/" && parsed.pathname !== "") return false;
  if (parsed.origin === ENABLE_BANKING_API_URL) return true;
  return allowLoopback && parsed.protocol === "http:" && isLoopbackHost(parsed.hostname);
}

function parseBrokerInput(input: BrokerInput): EnableBankingBrokerRequest | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const obj = input as Record<string, BrokerInput>;
  const keyRef = obj.keyRef;
  const appId = obj.appId;
  const method = obj.method;
  const path = obj.path;
  if (
    typeof keyRef !== "string" ||
    !keyRef.trim() ||
    typeof appId !== "string" ||
    !appId.trim() ||
    (method !== "GET" && method !== "POST" && method !== "DELETE") ||
    typeof path !== "string" ||
    !isAllowedEnableBankingRoute(method, path)
  ) {
    return undefined;
  }
  let query: Record<string, string> | undefined;
  if (obj.query !== undefined) {
    if (!obj.query || typeof obj.query !== "object" || Array.isArray(obj.query)) return undefined;
    query = {};
    for (const [k, v] of Object.entries(obj.query)) {
      if (typeof v !== "string") return undefined;
      query[k] = v;
    }
  }
  let body: Record<string, unknown> | undefined;
  if (obj.body !== undefined) {
    if (method !== "POST" || !obj.body || typeof obj.body !== "object" || Array.isArray(obj.body))
      return undefined;
    body = obj.body as Record<string, unknown>;
  }
  let expect: EnableBankingDispatchExpect | undefined;
  if (obj.expect !== undefined) {
    if (!obj.expect || typeof obj.expect !== "object" || Array.isArray(obj.expect))
      return undefined;
    const exp = obj.expect as Record<string, BrokerInput>;
    if (
      typeof exp.rowId !== "string" ||
      !exp.rowId.trim() ||
      typeof exp.sessionId !== "string" ||
      !exp.sessionId.trim() ||
      typeof exp.accountUid !== "string" ||
      !exp.accountUid.trim()
    ) {
      return undefined;
    }
    expect = { rowId: exp.rowId, sessionId: exp.sessionId, accountUid: exp.accountUid };
  }
  return {
    keyRef,
    appId,
    method,
    path,
    ...(query ? { query } : {}),
    ...(body ? { body } : {}),
    ...(expect ? { expect } : {}),
  };
}

function signEnableBankingJwt(privateKey: Buffer, appId: string, nowSec: number): string {
  const header = Buffer.from(
    JSON.stringify({ typ: "JWT", alg: "RS256", kid: appId }),
    "utf8",
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: "enablebanking.com",
      aud: "api.enablebanking.com",
      iat: nowSec,
      exp: nowSec + ENABLE_BANKING_JWT_TTL_SECONDS,
    }),
    "utf8",
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const isPem =
    privateKey.length >= 11 && privateKey.subarray(0, 11).toString("ascii") === "-----BEGIN ";
  const signature = signer
    .sign(isPem ? privateKey : { key: privateKey, format: "der", type: "pkcs8" })
    .toString("base64url");
  return `${signingInput}.${signature}`;
}

export function enableBankingSecretBroker(
  options: {
    baseUrl?: string;
    /** Test-only composition flag permitting an `http://127.0.0.1` / `localhost` stand-in. */
    allowLoopbackBaseUrl?: boolean;
    /** Optional dispatch-time guard run right before sending HTTP (returns refusal text to abort). */
    beforeSend?: (req: {
      method: string;
      path: string;
      expect?: EnableBankingDispatchExpect;
    }) => string | undefined;
    fetch?: typeof fetch;
    now?: () => number;
  } = {},
): SecretBroker {
  const base = (options.baseUrl ?? ENABLE_BANKING_API_URL).replace(/\/+$/, "");
  const allowLoopback = options.allowLoopbackBaseUrl === true;
  if (!isAllowedEnableBankingBaseUrl(base, allowLoopback)) {
    throw new Error("Enable Banking broker destination must be https://api.enablebanking.com.");
  }
  const expectedOrigin = new URL(base).origin;
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  return {
    id: ENABLE_BANKING_BROKER,
    signIn: true,
    async prepare(input) {
      const req = parseBrokerInput(input);
      if (!req) return undefined;
      const url = new URL(`${base}${req.path}`);
      if (
        url.origin !== expectedOrigin ||
        url.username ||
        url.password ||
        url.hash ||
        !isAllowedEnableBankingBaseUrl(url.origin, allowLoopback)
      ) {
        return undefined;
      }
      if (req.query) {
        for (const [k, v] of Object.entries(req.query)) url.searchParams.set(k, v);
      }
      const bound = {
        url: url.href,
        method: req.method,
        path: req.path,
        appId: req.appId,
        ...(req.body ? { body: req.body } : {}),
      };
      return {
        facts: {
          broker: ENABLE_BANKING_BROKER,
          // i18n-exempt: internal Secrets broker label
          label: "Enable Banking",
          destination: url.origin,
          operation: `${req.method} ${req.path}`,
          inputDigest: sha256(canonical(bound)),
          read: req.method === "GET",
          // i18n-exempt: internal Secrets broker result description
          result: "Enable Banking API response",
          secrets: { key: req.keyRef },
        },
        async run(values): Promise<EnableBankingBrokerResponse> {
          const key = values.key;
          if (!key) throw new Error("Enable Banking key unavailable.");
          const blocked = options.beforeSend?.({
            method: req.method,
            path: req.path,
            ...(req.expect ? { expect: req.expect } : {}),
          });
          if (blocked) throw new Error(blocked);
          const jwt = signEnableBankingJwt(key, req.appId, Math.floor(now() / 1000));
          const headers: Record<string, string> = {
            // i18n-exempt: HTTP Authorization header
            Authorization: `Bearer ${jwt}`,
            Accept: "application/json",
          };
          const init: RequestInit = {
            method: req.method,
            headers,
            redirect: "error",
            credentials: "omit",
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          };
          if (req.body !== undefined) {
            headers["Content-Type"] = "application/json";
            init.body = JSON.stringify(req.body);
          }
          const response = await send(bound.url, init);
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
          return { status: response.status, ok: response.ok, body };
        },
      };
    },
  };
}
