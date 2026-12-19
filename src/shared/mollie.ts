/**
 * Mollie through Mollie's own MCP server (docs/integrations.md, "Mollie"):
 * Mollie's authorization server offers RFC 7591 registration with no client
 * secret and PKCE S256, and its resource metadata names no scopes, so the
 * built-in Mollie pick pins only the read scopes matching Mollie's documented
 * hosted MCP tool areas and refuses any token answer whose granted scope holds
 * a `.write` scope.
 */

/** Mollie's MCP server, which the pick connects and the binding knows by this address. */
export const MOLLIE_MCP_ADDRESS = "https://mcp.mollie.com/mcp";

/** Whether an MCP server's address is Mollie's, however its case or a trailing slash is written. */
export function isMollieAddress(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  const mollie = new URL(MOLLIE_MCP_ADDRESS);
  return (
    url.protocol === mollie.protocol &&
    url.host === mollie.host &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    url.pathname.replace(/\/+$/, "") === mollie.pathname
  );
}

/** The name a Mollie row takes from the pick. */
// i18n-exempt: a name, Mollie's own in every language
export const MOLLIE_NAME = "Mollie";

/**
 * The 8 `.read` scopes mapped 1-to-1 to the 16 read tools published in Mollie's
 * official `github.com/mollie/ai` (`packages/agent-toolkit/src/toolkit.ts`) and
 * verified against each endpoint's OAuth permission in
 * `https://docs.mollie.com/reference/` and `scopes_supported` at
 * `https://my.mollie.com/.well-known/oauth-authorization-server`.
 * Zero `.write` scopes and zero unbacked scopes are requested.
 */
export const MOLLIE_READ_SCOPES: readonly string[] = [
  "balances.read", // list_balances, get_balance
  "customers.read", // list_customers, get_customer
  "payment-links.read", // list_payment_links, get_payment_link, list_payment_link_payments
  "payments.read", // list_payments, get_payment, list_methods
  "refunds.read", // list_refunds
  "sales-invoices.read", // list_sales_invoices, get_sales_invoice
  "settlements.read", // list_settlements, get_settlement
  "subscriptions.read", // list_subscriptions
];

const MOLLIE_READ_SCOPE_SET = new Set<string>(MOLLIE_READ_SCOPES);

/** Any `.write` scopes present in a space-delimited OAuth granted scope string. */
export function mollieWriteScopes(granted: string | undefined): string[] {
  if (!granted) return [];
  return granted.split(/\s+/).filter((scope) => scope.length > 0 && /\.write$/i.test(scope));
}

/**
 * Whether a saved or granted scope string is a verified read-only Mollie grant:
 * non-empty, zero `.write` scopes, and every scope within `MOLLIE_READ_SCOPES`.
 */
export function isVerifiedMollieReadOnlyScope(scope: string | undefined): boolean {
  if (!scope) return false;
  const parts = scope.split(/\s+/).filter((token) => token.length > 0);
  if (parts.length === 0) return false;
  return parts.every((token) => MOLLIE_READ_SCOPE_SET.has(token));
}

/**
 * Whether Settings → Integrations should show the one-press Mollie chip:
 * requires a resolved local home or a paired view whose home advertises
 * `mollie-connector`, and hides once a Mollie row is connected.
 */
export function showsMollieChip(
  thisMac: { role: string; mollieConnector?: true } | null | undefined,
  integrations: readonly { kind: string; runs?: string }[],
): boolean {
  const supported =
    thisMac?.role === "home" || (thisMac?.role === "view" && thisMac.mollieConnector === true);
  if (!supported) return false;
  return !integrations.some((row) => row.kind === "mcp" && isMollieAddress(row.runs ?? ""));
}
