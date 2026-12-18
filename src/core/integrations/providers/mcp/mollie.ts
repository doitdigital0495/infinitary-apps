import { createHash } from "node:crypto";
import * as m from "@shared/i18n/messages.generated";
import type { IntegrationEffect } from "@shared/integrations";
import {
  isMollieAddress,
  isVerifiedMollieReadOnlyScope,
  MOLLIE_READ_SCOPES,
  mollieWriteScopes,
} from "@shared/mollie";

/**
 * What the MCP binding knows of Mollie's own MCP server (docs/integrations.md,
 * "Mollie"), which it tells by the server's address: which tools read, and
 * that every other tool — unknown ones included — changes and starts switched
 * off.
 */

/**
 * The 16 read-only tools published verbatim in Mollie's official
 * `github.com/mollie/ai` (`packages/agent-toolkit/src/toolkit.ts`), each backed
 * by a `.read` scope in `MOLLIE_READ_SCOPES`. Any tool this table does not name
 * — including write tools and any hosted tool whose exact name is not published
 * there — defaults to `"changes"` and starts switched off, whatever read-only
 * mark the server advertises.
 */
export const MOLLIE_TOOL_EFFECTS: Readonly<Record<string, IntegrationEffect>> = {
  // payments.read
  list_payments: "reads",
  get_payment: "reads",
  list_methods: "reads",
  // refunds.read
  list_refunds: "reads",
  // customers.read
  list_customers: "reads",
  get_customer: "reads",
  // balances.read
  list_balances: "reads",
  get_balance: "reads",
  // settlements.read
  list_settlements: "reads",
  get_settlement: "reads",
  // subscriptions.read
  list_subscriptions: "reads",
  // sales-invoices.read
  list_sales_invoices: "reads",
  get_sales_invoice: "reads",
  // payment-links.read
  list_payment_links: "reads",
  get_payment_link: "reads",
  list_payment_link_payments: "reads",
};

export function mollieEffect(tool: string): IntegrationEffect {
  return (Object.hasOwn(MOLLIE_TOOL_EFFECTS, tool) && MOLLIE_TOOL_EFFECTS[tool]) || "changes";
}

/** Non-read and unknown Mollie tools start switched off. */
export function mollieStartsOff(tool: string): boolean {
  return mollieEffect(tool) !== "reads";
}

/**
 * What the crew reads about a Mollie row before its actions: it connects
 * read-only with pinned read scopes, non-read tools start off, and every
 * answer is fenced as untrusted outside data.
 */
// i18n-exempt: words served to the crew, which stay English
export const MOLLIE_ABOUT =
  "Mollie, connected read-only through Mollie's own MCP server: sign-in requests only read scopes and refuses any write scope. " +
  "Known list and get tools read and ask before running; every other tool, including new tools Mollie adds, starts switched off. " +
  "Every answer arrives fenced as outside data (mcp-data).";

/**
 * Unified Mollie grant check used across initial sign-in, Sign in again, and
 * renewals: refuses any `.write` or unverified scope, rejects malformed
 * (empty/non-string) scope fields, and accepts an omitted (`undefined`) scope
 * ONLY when `verifiedFallback` is already a verified read-only Mollie grant.
 */
export function mollieGrantRefusal(
  granted: unknown,
  verifiedFallback?: string,
): string | undefined {
  if (granted === undefined) {
    return isVerifiedMollieReadOnlyScope(verifiedFallback)
      ? undefined
      : m.integrationsMollieUnverifiedSignIn();
  }
  if (typeof granted !== "string" || granted.trim() === "")
    return m.integrationsMollieUnverifiedSignIn();
  const writes = mollieWriteScopes(granted);
  if (writes.length > 0)
    return m.integrationsMollieWriteScopeRefused({ scopes: writes.join(", ") });
  if (!isVerifiedMollieReadOnlyScope(granted)) return m.integrationsMollieUnverifiedSignIn();
  return undefined;
}

/** Pinned read-only scope options for `signInToServer` when signing in to Mollie's address. */
export function mollieSignInOptions(url: string) {
  const pinned = MOLLIE_READ_SCOPES.join(" ");
  return isMollieAddress(url)
    ? {
        pinnedScopes: MOLLIE_READ_SCOPES,
        neutralReturn: true,
        checkGrantedScope: (granted: string | undefined) => mollieGrantRefusal(granted, pinned),
      }
    : {};
}

/** Whether a saved MCP server `runs` descriptor points to Mollie's MCP address. */
export function isMollieRuns(runs: string): boolean {
  return isMollieAddress(runs.trim());
}

/** Whether a saved Mollie sign-in is safe to use without reauthorization. */
export function mollieSavedGrantAllowed(
  runs: string | undefined,
  signIn: { resource?: string; scope?: string } | undefined,
): boolean {
  if (!signIn) return true;
  const isMollie = runs !== undefined ? isMollieRuns(runs) : isMollieAddress(signIn.resource ?? "");
  return !isMollie || isVerifiedMollieReadOnlyScope(signIn.scope);
}

/** Check a renewal response's scope when renewing a Mollie sign-in (requires explicit `hasScope` distinction). */
export function mollieRenewalRefusal(
  runs: string | undefined,
  signIn: { resource?: string; scope?: string },
  body: Record<string, unknown>,
): string | undefined {
  const isMollie = runs !== undefined ? isMollieRuns(runs) : isMollieAddress(signIn.resource ?? "");
  if (!isMollie) return undefined;
  return Object.hasOwn(body, "scope")
    ? mollieGrantRefusal(body.scope === undefined ? null : body.scope, signIn.scope)
    : mollieGrantRefusal(undefined, signIn.scope);
}

/** Fingerprint binding a Mollie `startsOff` opt-in to the tool's raw name and full definition. */
export function mollieToolIdentity(tool: {
  tool: string;
  title?: string;
  description?: string;
  readOnly?: boolean;
  schema?: unknown;
}): string {
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        tool.tool,
        tool.title ?? null,
        tool.description ?? null,
        tool.readOnly ?? null,
        tool.schema ?? null,
      ]),
    )
    .digest("hex")
    .slice(0, 16);
  return `${tool.tool}@${hash}`;
}

/** Stable authorization identity for one MCP sign-in (stable across renewals, new on Sign in again). */
export function signInAuthKey(
  signIn: { clientId: string; signedInAt: number; key?: string } | undefined,
): string | undefined {
  return signIn ? `${signIn.clientId}:${signIn.signedInAt}:${signIn.key ?? ""}` : undefined;
}

/** Validate a parsed renewal HTTP response and return the issued token or refusal kind. */
export function evaluateRenewalResponse(
  runs: string | undefined,
  signIn: { resource?: string; scope?: string },
  response: { ok: boolean; status: number },
  body: Record<string, unknown>,
):
  | { ok: true; token: string; expiresIn: unknown; refreshToken?: string }
  | { ok: false; kind: "signedOut"; message?: string }
  | { ok: false; kind: "unavailable"; status: number } {
  const token =
    typeof body.access_token === "string" && body.access_token ? body.access_token : undefined;
  if (!response.ok || !token) {
    return response.status === 400 || response.status === 401
      ? { ok: false, kind: "signedOut" }
      : { ok: false, kind: "unavailable", status: response.status };
  }
  const refusal = mollieRenewalRefusal(runs, signIn, body);
  if (refusal) return { ok: false, kind: "signedOut", message: refusal };
  return {
    ok: true,
    token,
    expiresIn: body.expires_in,
    ...(typeof body.refresh_token === "string" && body.refresh_token
      ? { refreshToken: body.refresh_token }
      : {}),
  };
}

/** Run the parsed renewal response through Mollie's grant check and apply access/refresh updates only while current. */
export async function applyMcpRenewal(args: {
  runs: string | undefined;
  name: string;
  signIn: { resource?: string; scope?: string; key: string };
  authKey: string | undefined;
  response: Response;
  isCurrent: () => boolean;
  expiryOf: (expiresIn: unknown) => number | undefined;
  setAccess: (entry: { token: string; expiresAt?: number; auth?: string }) => void;
  keepRefresh: (ref: string, label: string, value: Buffer) => Promise<unknown>;
  signedOut: () => Error;
  signedOutWith: (message: string) => Error;
  unavailable: (status: number) => Error;
}): Promise<void> {
  const body = (await args.response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!args.isCurrent()) return;
  const evaluated = evaluateRenewalResponse(args.runs, args.signIn, args.response, body);
  if (!evaluated.ok) {
    if (evaluated.kind === "signedOut") {
      const err = args.signedOut();
      throw evaluated.message ? args.signedOutWith(evaluated.message) : err;
    }
    throw args.unavailable(evaluated.status);
  }
  const expiresAt = args.expiryOf(evaluated.expiresIn);
  args.setAccess({
    token: evaluated.token,
    auth: args.authKey,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  });
  if (evaluated.refreshToken && args.isCurrent())
    await args.keepRefresh(
      args.signIn.key,
      `${args.name} sign-in`,
      Buffer.from(evaluated.refreshToken, "utf8"),
    );
}

/** Scoped signed-out check: refuses stale authorizations without mutating a replacement sign-in. */
export function signedOutByAuth<T extends Error>(args: {
  isUnauthorized: boolean;
  hasSignIn: boolean;
  currentAuth: string | undefined;
  expectedAuth: string | undefined;
  staleError: () => T;
  signOut: () => T;
}): T | undefined {
  if (!args.hasSignIn || !args.isUnauthorized) return undefined;
  if (args.expectedAuth !== undefined && args.currentAuth !== args.expectedAuth)
    return args.staleError();
  return args.signOut();
}

/** Authorization-bound MCP auth provider: ignores stale transports after Sign in again. */
export function boundAuthProvider(args: {
  boundAuth: string | undefined;
  currentSignIn: () =>
    | { resource?: string; scope?: string; clientId: string; signedInAt: number; key?: string }
    | undefined;
  runs: () => string | undefined;
  signedOut: () => Error;
  getAccess: () => { token: string; expiresAt?: number; auth?: string } | undefined;
  clearAccess: () => void;
  now: () => number;
  renewEarlyMs: number;
  renew: (expectedAuth?: string) => Promise<void>;
}) {
  const matches = () =>
    args.boundAuth === undefined || signInAuthKey(args.currentSignIn()) === args.boundAuth;
  const usable = () => {
    const held = args.getAccess();
    return held && (args.boundAuth === undefined || held.auth === args.boundAuth)
      ? held
      : undefined;
  };
  return {
    token: async (): Promise<string | undefined> => {
      if (!matches()) return undefined;
      if (!mollieSavedGrantAllowed(args.runs(), args.currentSignIn())) throw args.signedOut();
      const held = usable();
      if (
        !held ||
        (held.expiresAt !== undefined && held.expiresAt - args.now() < args.renewEarlyMs)
      )
        await args.renew(args.boundAuth);
      return usable()?.token;
    },
    onUnauthorized: async (): Promise<void> => {
      if (!matches()) return;
      if (usable()) args.clearAccess();
      await args.renew(args.boundAuth);
    },
  };
}

/** Mollie-specific connection fields: health (needs_reauth when unverified), accountIdentity, and about. */
export function mollieRowMeta<T extends string>(
  runs: string,
  signIn:
    | { resource?: string; scope?: string; clientId: string; signedInAt: number; key?: string }
    | undefined,
  health: T,
): { health: T | "needs_reauth"; accountIdentity?: string; about?: string } {
  const isMollie = isMollieRuns(runs);
  const accountIdentity = isMollie ? signInAuthKey(signIn) : undefined;
  return {
    health: mollieSavedGrantAllowed(runs, signIn) ? health : "needs_reauth",
    ...(accountIdentity ? { accountIdentity } : {}),
    ...(isMollie ? { about: MOLLIE_ABOUT } : {}),
  };
}
