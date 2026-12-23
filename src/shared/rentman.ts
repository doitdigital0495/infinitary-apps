/**
 * Rentman through Rentman's own MCP server (docs/integrations.md, "Rentman"):
 * the binding knows the server by its address and shows actions of its
 * own in place of the server's tools, whose every call mixes reads and writes.
 */

/** Rentman's MCP server, which the pick connects and the binding knows by this address. */
export const RENTMAN_MCP_ADDRESS = "https://mcp.rentman.net/mcp";

/** Whether an MCP server's address is Rentman's, however its case or a trailing slash is written. */
export function isRentmanAddress(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  const rentman = new URL(RENTMAN_MCP_ADDRESS);
  return (
    url.protocol === rentman.protocol &&
    url.host === rentman.host &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    url.pathname.replace(/\/+$/, "") === rentman.pathname
  );
}

/** The name a Rentman row takes from the pick. */
// i18n-exempt: a name, Rentman's own in every language
export const RENTMAN_NAME = "Rentman";

/**
 * Whether Settings → Integrations should show the one-press Rentman chip:
 * requires a resolved local home or a paired view whose home advertises
 * `rentman-connector`, and hides once a Rentman row is connected.
 */
export function showsRentmanChip(
  thisMac: { role: string; rentmanConnector?: true } | null | undefined,
  integrations: readonly { kind: string; runs?: string }[],
): boolean {
  const supported =
    thisMac?.role === "home" || (thisMac?.role === "view" && thisMac.rentmanConnector === true);
  if (!supported) return false;
  return !integrations.some((row) => row.kind === "mcp" && isRentmanAddress(row.runs ?? ""));
}
