import { createHash, randomBytes } from "node:crypto";
import {
  isOutlookUuid,
  isValidOutlookClientId,
  isValidOutlookTenantId,
  OUTLOOK_CONSUMERS_TENANT,
  OUTLOOK_SCOPES,
  type OutlookMailboxType,
  type OutlookRunsConfig,
} from "@shared/outlook";
import { cutText } from "@shared/textCut";
import type { SignInReturnTo } from "../../../signInReturns";
import { listenOnLoopback } from "../../loopback";

/**
 * Microsoft OAuth 2.0 authorization-code sign-in with PKCE (S256) and state
 * for the local Outlook read-and-draft connector (docs/integrations.md,
 * "Outlook"): public client only (no client secret), supporting either a
 * single Microsoft Entra work tenant or personal `/consumers` accounts.
 *
 * Strictly validates returned scopes (requires Mail.Read and Mail.ReadWrite;
 * refuses Mail.Send and any shared or application mail scope) and binds the
 * signed-in Microsoft account's tenant (`tid`) and subject (`oid`/`sub`) from
 * the ID token so renewals cannot silently switch accounts or tenants.
 */

export const OUTLOOK_SIGN_IN_TIMEOUT_MS = 30_000;
// Entra's Mobile and desktop redirect `http://localhost` ignores the ephemeral port
// but enforces exact path matching, so the loopback callback listens at `/`.
const CALLBACK_PATH = "/";
const MICROSOFT_LOGIN_ORIGIN = "https://login.microsoftonline.com";

const ALLOWED_OUTLOOK_SCOPES = new Set([
  "openid",
  "profile",
  "email",
  "offline_access",
  "mail.read",
  "mail.readwrite",
  "user.read",
]);

export class OutlookSignInError extends Error {}

export type OutlookIdentity = {
  boundTenantId: string;
  accountId: string;
  account: string;
};

export type OutlookIssued = {
  authority: string;
  tokenEndpoint: string;
  accessToken: string;
  expiresAt: number;
  refreshToken: string;
  scopes: string[];
  identity: OutlookIdentity;
};

export type OutlookTokenAnswer = {
  accessToken: string;
  expiresAt: number;
  refreshToken?: string;
  scopes: string[];
  identity?: OutlookIdentity;
};

/**
 * Build and verify the Microsoft OAuth v2.0 authority URL for a configured
 * Outlook row. In packaged runs `authBaseUrl` is never supplied and only
 * `https://login.microsoftonline.com` is permitted.
 */
export function outlookAuthorityOf(
  config: OutlookRunsConfig,
  authBaseUrl?: string,
): { authority: string; authorizeEndpoint: string; tokenEndpoint: string } {
  const segment = config.mailboxType === "personal" ? "consumers" : config.tenantId.trim();
  if (config.mailboxType === "work" && !isValidOutlookTenantId(segment)) {
    throw new OutlookSignInError(
      "Outlook requires a single Microsoft Entra tenant ID (a GUID or verified domain).",
    );
  }
  const base = normalizeAuthOrigin(authBaseUrl);
  const authority = `${base}/${encodeURIComponent(segment)}/oauth2/v2.0`;
  return {
    authority,
    authorizeEndpoint: `${authority}/authorize`,
    tokenEndpoint: `${authority}/token`,
  };
}

function normalizeAuthOrigin(override?: string): string {
  if (!override) return MICROSOFT_LOGIN_ORIGIN;
  let url: URL;
  try {
    url = new URL(override);
  } catch {
    throw new OutlookSignInError("Invalid Outlook authentication base URL.");
  }
  const isLoopback =
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
  if (url.protocol !== "https:" && !isLoopback) {
    throw new OutlookSignInError("Outlook authentication URL must use https or loopback http.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new OutlookSignInError(
      "Outlook authentication URL must not contain credentials or query.",
    );
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Normalize a Microsoft Graph / OIDC scope token to lowercase without the Graph URI prefix. */
function normalizeScope(raw: string): string {
  return raw
    .trim()
    .replace(/^https:\/\/graph\.microsoft\.com\//i, "")
    .toLowerCase();
}

/**
 * Verify granted scopes from initial sign-in or token renewal:
 * - Never permits Mail.Send or any `.shared` / `.all` / unrelated scope.
 * - Requires both Mail.Read and Mail.ReadWrite.
 */
export function validateOutlookScopes(rawScope: unknown): string[] {
  if (typeof rawScope !== "string" || !rawScope.trim()) {
    throw new OutlookSignInError(
      "Microsoft did not return the granted Outlook scopes. Sign in again.",
    );
  }
  const original = rawScope.trim().split(/\s+/).filter(Boolean);
  const normalized = original.map(normalizeScope);
  for (const scope of normalized) {
    if (scope === "mail.send" || scope.startsWith("mail.send.")) {
      throw new OutlookSignInError(
        "Microsoft granted Mail.Send, which this read-and-draft Outlook connector refuses. Remove Mail.Send from the Entra app registration and sign in again.",
      );
    }
    if (scope.endsWith(".shared") || scope.endsWith(".all")) {
      throw new OutlookSignInError(
        `Microsoft granted a broad or shared scope (${cutText(scope, 64)}), which this Outlook connector refuses.`,
      );
    }
    if (!ALLOWED_OUTLOOK_SCOPES.has(scope)) {
      throw new OutlookSignInError(
        `Microsoft granted an unexpected scope (${cutText(scope, 64)}), which this Outlook connector refuses.`,
      );
    }
  }
  if (!normalized.includes("mail.read") || !normalized.includes("mail.readwrite")) {
    throw new OutlookSignInError(
      "Outlook needs both Mail.Read and Mail.ReadWrite delegated permissions. Check the Entra app permissions and sign in again.",
    );
  }
  return [...new Set(normalized)];
}

/**
 * Decode and validate identity claims from Microsoft's `id_token` returned
 * directly by the TLS token endpoint (OIDC Core §3.1.3.7).
 */
export function parseOutlookIdentity(
  idToken: unknown,
  expected: {
    clientId: string;
    mailboxType: OutlookMailboxType;
    tenantId: string;
    boundTenantId?: string;
    accountId?: string;
  },
): OutlookIdentity {
  if (typeof idToken !== "string" || !idToken.trim()) {
    throw new OutlookSignInError(
      "Microsoft did not return an identity token to bind this Outlook account.",
    );
  }
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts[1]) {
    throw new OutlookSignInError("Microsoft returned a malformed identity token.");
  }
  let claims: Record<string, unknown>;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not object");
    }
    claims = parsed as Record<string, unknown>;
  } catch {
    throw new OutlookSignInError("Microsoft returned an unreadable identity token.");
  }
  const aud = claims.aud;
  const matchesAud =
    typeof aud === "string"
      ? aud.toLowerCase() === expected.clientId.toLowerCase()
      : Array.isArray(aud) &&
        aud.some(
          (entry) =>
            typeof entry === "string" && entry.toLowerCase() === expected.clientId.toLowerCase(),
        );
  if (!matchesAud) {
    throw new OutlookSignInError(
      "Microsoft returned an identity token issued for another client ID.",
    );
  }
  const tid = typeof claims.tid === "string" ? claims.tid.trim() : "";
  const oid = typeof claims.oid === "string" ? claims.oid.trim() : "";
  const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
  const accountId = oid || sub;
  const preferred =
    typeof claims.preferred_username === "string" ? claims.preferred_username.trim() : "";
  const email = typeof claims.email === "string" ? claims.email.trim() : "";
  const upn = typeof claims.upn === "string" ? claims.upn.trim() : "";
  const account = preferred || email || upn;

  if (!tid || !accountId || !account) {
    throw new OutlookSignInError(
      "Microsoft's identity token did not identify the signed-in account and tenant.",
    );
  }
  if (expected.mailboxType === "personal") {
    if (tid.toLowerCase() !== OUTLOOK_CONSUMERS_TENANT) {
      throw new OutlookSignInError(
        "Expected a personal Outlook.com account, but Microsoft signed in to a work or school tenant.",
      );
    }
  } else {
    if (tid.toLowerCase() === OUTLOOK_CONSUMERS_TENANT) {
      throw new OutlookSignInError(
        "Expected a work or school Microsoft 365 tenant account, but Microsoft signed in to a personal account.",
      );
    }
    if (
      isOutlookUuid(expected.tenantId) &&
      tid.toLowerCase() !== expected.tenantId.trim().toLowerCase()
    ) {
      throw new OutlookSignInError(
        "Microsoft signed in to a different tenant than the configured work tenant ID.",
      );
    }
  }
  if (expected.boundTenantId && tid.toLowerCase() !== expected.boundTenantId.toLowerCase()) {
    throw new OutlookSignInError(
      "Outlook token renewal returned a different tenant than the connected account.",
    );
  }
  if (expected.accountId && accountId !== expected.accountId) {
    throw new OutlookSignInError(
      "Outlook token renewal returned a different account than the connected account.",
    );
  }
  return { boundTenantId: tid, accountId, account };
}

/** Parse and validate a Microsoft OAuth v2.0 token response (initial sign-in or refresh renewal). */
export function parseOutlookTokenBody(
  body: Record<string, unknown>,
  now: number,
  expected: {
    clientId: string;
    mailboxType: OutlookMailboxType;
    tenantId: string;
    boundTenantId?: string;
    accountId?: string;
    requireRefreshToken: boolean;
    requireIdentity: boolean;
  },
): OutlookTokenAnswer {
  const accessToken =
    typeof body.access_token === "string" && body.access_token.trim()
      ? body.access_token
      : undefined;
  const expiresIn =
    typeof body.expires_in === "number" && Number.isFinite(body.expires_in) && body.expires_in > 0
      ? body.expires_in
      : undefined;
  if (!accessToken || expiresIn === undefined) {
    throw new OutlookSignInError("Microsoft did not return a usable access token.");
  }
  const scopes = validateOutlookScopes(body.scope);
  const refreshToken =
    typeof body.refresh_token === "string" && body.refresh_token.trim()
      ? body.refresh_token
      : undefined;
  if (expected.requireRefreshToken && !refreshToken) {
    throw new OutlookSignInError(
      "Microsoft did not return a refresh token (offline_access). Sign in again.",
    );
  }
  const identity =
    expected.requireIdentity || body.id_token !== undefined
      ? parseOutlookIdentity(body.id_token, expected)
      : undefined;
  return {
    accessToken,
    expiresAt: now + expiresIn * 1000,
    ...(refreshToken ? { refreshToken } : {}),
    scopes,
    ...(identity ? { identity } : {}),
  };
}

/**
 * Perform Microsoft authorization-code sign-in with PKCE (S256) and state over
 * a loopback callback (`http://localhost:<port>`).
 */
export async function signInToOutlook(options: {
  name: string;
  config: OutlookRunsConfig;
  clientId: string;
  open: (url: string, to: SignInReturnTo) => Promise<void>;
  signal: AbortSignal;
  now: () => number;
  authBaseUrl?: string;
  fetch?: typeof fetch;
  loopbackPort?: number;
}): Promise<OutlookIssued> {
  const clientId = options.clientId.trim();
  if (!isValidOutlookClientId(clientId)) {
    throw new OutlookSignInError("Enter a valid Microsoft Entra Application (client) ID GUID.");
  }
  const endpoints = outlookAuthorityOf(options.config, options.authBaseUrl);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest().toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const ended = new AbortController();
  const loopback = await listenOnLoopback({
    state,
    path: CALLBACK_PATH,
    signal: options.signal,
    name: options.name,
    localhost: true,
    ...(options.loopbackPort !== undefined ? { port: options.loopbackPort } : {}),
  });
  try {
    const redirectUri = `http://localhost:${loopback.port}`;
    const authorize = new URL(endpoints.authorizeEndpoint);
    for (const [key, value] of Object.entries({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      response_mode: "query",
      scope: OUTLOOK_SCOPES.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    })) {
      authorize.searchParams.set(key, value);
    }
    await options.open(authorize.href, { port: loopback.port, ended: ended.signal });
    const { code } = await loopback.answered;

    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(endpoints.tokenEndpoint, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          client_id: clientId,
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          scope: OUTLOOK_SCOPES.join(" "),
        }),
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(OUTLOOK_SIGN_IN_TIMEOUT_MS)]),
      });
    } catch {
      if (options.signal.aborted) throw new OutlookSignInError("The sign-in was cancelled.");
      throw new OutlookSignInError("Could not reach Microsoft to finish signing in to Outlook.");
    }
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const codeText = typeof body.error === "string" ? ` (${cutText(body.error, 64)})` : "";
      throw new OutlookSignInError(`Microsoft did not finish signing in to Outlook${codeText}.`);
    }
    const parsed = parseOutlookTokenBody(body, options.now(), {
      clientId,
      mailboxType: options.config.mailboxType,
      tenantId: options.config.tenantId,
      requireRefreshToken: true,
      requireIdentity: true,
    });
    if (!parsed.refreshToken || !parsed.identity) {
      throw new OutlookSignInError("Microsoft returned an incomplete Outlook sign-in.");
    }
    return {
      authority: endpoints.authority,
      tokenEndpoint: endpoints.tokenEndpoint,
      accessToken: parsed.accessToken,
      expiresAt: parsed.expiresAt,
      refreshToken: parsed.refreshToken,
      scopes: parsed.scopes,
      identity: parsed.identity,
    };
  } finally {
    ended.abort();
    loopback.close();
  }
}
