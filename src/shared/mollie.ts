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
 * The 16 `.read` scopes chosen from Mollie's documented hosted MCP server tool
 * areas (`https://docs.mollie.com/docs/mollie-mcp-server`, "What you can do":
 * Payments, Payment links, Customers, Subscriptions, Mandates, Captures,
 * Balances, Settlements, Sales invoices, Invoices, Payment methods, Terminals,
 * Webhooks, Profiles) and verified in `scopes_supported` at
 * `https://my.mollie.com/.well-known/oauth-authorization-server`.
 * Zero `.write` scopes and zero unrelated issuer scopes are requested.
 */
export const MOLLIE_READ_SCOPES: readonly string[] = [
  "balance-reports.read", // Balances: balance reports
  "balance-transfers.read", // Balances: balance transfers
  "balances.read", // Balances: balance and transactions
  "customers.read", // Customers
  "invoices.read", // Invoices billed by Mollie
  "mandates.read", // Mandates
  "organizations.read", // Payment methods / organization
  "payment-links.read", // Payment links
  "payments.read", // Payments, captures, chargebacks
  "profiles.read", // Profiles and payment methods
  "refunds.read", // Settlement refunds
  "sales-invoices.read", // Sales invoices
  "settlements.read", // Settlements
  "subscriptions.read", // Subscriptions
  "terminals.read", // Terminals
  "webhooks.read", // Webhooks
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
