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
 * Known read-only (`list_*` and `get_*`) tools corresponding to the 14 tool
 * areas documented at `https://docs.mollie.com/docs/mollie-mcp-server` ("What
 * you can do"). Any tool this table does not name defaults to `"changes"` and
 * starts switched off, whatever read-only mark the server advertises, so a
 * write tool or a tool Mollie adds later cannot run unless explicitly turned on.
 */
export const MOLLIE_TOOL_EFFECTS: Readonly<Record<string, IntegrationEffect>> = {
  // Payments
  list_payments: "reads",
  get_payment: "reads",
  // Payment links
  list_payment_links: "reads",
  get_payment_link: "reads",
  list_payment_link_payments: "reads",
  // Customers
  list_customers: "reads",
  get_customer: "reads",
  list_customer_payments: "reads",
  // Subscriptions
  list_subscriptions: "reads",
  list_all_subscriptions: "reads",
  get_subscription: "reads",
  list_subscription_payments: "reads",
  // Mandates
  list_mandates: "reads",
  get_mandate: "reads",
  // Captures
  list_captures: "reads",
  get_capture: "reads",
  // Balances
  list_balances: "reads",
  get_balance: "reads",
  get_primary_balance: "reads",
  get_balance_report: "reads",
  list_balance_transactions: "reads",
  // Settlements
  list_settlements: "reads",
  get_settlement: "reads",
  get_next_settlement: "reads",
  get_open_settlement: "reads",
  list_settlement_payments: "reads",
  list_settlement_refunds: "reads",
  list_settlement_chargebacks: "reads",
  list_settlement_captures: "reads",
  // Sales invoices
  list_sales_invoices: "reads",
  get_sales_invoice: "reads",
  // Invoices
  list_invoices: "reads",
  get_invoice: "reads",
  // Payment methods
  list_methods: "reads",
  list_all_methods: "reads",
  get_method: "reads",
  // Terminals
  list_terminals: "reads",
  get_terminal: "reads",
  // Webhooks
  list_webhooks: "reads",
  get_webhook: "reads",
  // Profiles
  list_profiles: "reads",
  get_profile: "reads",
  get_current_profile: "reads",
  // Refunds and chargebacks (settlement details)
  list_refunds: "reads",
  list_all_refunds: "reads",
  get_refund: "reads",
  list_chargebacks: "reads",
  list_all_chargebacks: "reads",
  get_chargeback: "reads",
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

/** Authorization epoch binding Mollie `startsOff` opt-ins to one sign-in (stable across renewals, new on Sign in again). */
export function mollieConsentEpoch(
  runs: string,
  signIn: { clientId: string; signedInAt: number } | undefined,
): string | undefined {
  return isMollieRuns(runs) && signIn ? `${signIn.clientId}:${signIn.signedInAt}` : undefined;
}

/** Mollie-specific connection fields: health (needs_reauth when unverified), consentEpoch, and about. */
export function mollieRowMeta<T extends string>(
  runs: string,
  signIn: { resource?: string; scope?: string; clientId: string; signedInAt: number } | undefined,
  health: T,
): { health: T | "needs_reauth"; consentEpoch?: string; about?: string } {
  const isMollie = isMollieRuns(runs);
  const epoch = isMollie && signIn ? `${signIn.clientId}:${signIn.signedInAt}` : undefined;
  return {
    health: mollieSavedGrantAllowed(runs, signIn) ? health : "needs_reauth",
    ...(epoch ? { consentEpoch: epoch } : {}),
    ...(isMollie ? { about: MOLLIE_ABOUT } : {}),
  };
}
