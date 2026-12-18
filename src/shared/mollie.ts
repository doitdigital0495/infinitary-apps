/**
 * Mollie through Mollie's own MCP server (docs/integrations.md, "Mollie"):
 * Mollie's authorization server offers RFC 7591 registration with no client
 * secret and PKCE S256, and its resource metadata names no scopes, so the
 * built-in Mollie pick pins only Mollie's read scopes and refuses any token
 * answer whose granted scope holds a `.write` scope.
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
 * The 37 `.read` scopes from Mollie's authorization server metadata
 * (`scopes_supported` at `https://my.mollie.com/.well-known/oauth-authorization-server`).
 * Zero `.write` scopes are requested on initial sign-in or Sign in again.
 */
export const MOLLIE_READ_SCOPES: readonly string[] = [
  "balance-reports.read",
  "balance-transfers.read",
  "balances.read",
  "business-account-draft-transfers.read",
  "business-account-transfers.read",
  "business-accounts.read",
  "clients.read",
  "customers.read",
  "disputes.read",
  "events.read",
  "external-accounts.read",
  "files.read",
  "invoice-templates.read",
  "invoices.read",
  "mandates.read",
  "onboarding.read",
  "orders.read",
  "organizations.read",
  "payment-links.read",
  "payments.read",
  "payouts.read",
  "persons.read",
  "pricing-rates.read",
  "pricing-segments.read",
  "profiles.read",
  "refunds.read",
  "reports.read",
  "sales-invoices.read",
  "sessions.read",
  "settlements.read",
  "shipments.read",
  "subscriptions.read",
  "tax-scheme.read",
  "terminals.read",
  "unmatched-credit-transfers.read",
  "unreferenced-refunds.read",
  "webhooks.read",
];

/** Any `.write` scopes present in a space-delimited OAuth granted scope string. */
export function mollieWriteScopes(granted: string | undefined): string[] {
  if (!granted) return [];
  return granted.split(/\s+/).filter((scope) => scope.length > 0 && /\.write$/i.test(scope));
}
