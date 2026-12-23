import { type McpPolicy, NO_MCP_POLICY, serverAllowed, toolDenied } from "@shared/mcpPolicy";
import type { IntegrationActionSpec, IntegrationCaller, IntegrationConnection } from "./binding";
import { serverBlockedWords, toolDeniedWords } from "./heldWords";
import { namesOf } from "./splitActions";

/**
 * The administrator's MCP limits on one connection (docs/managed-policy.md,
 * "MCP servers"), for the service's call, ask and listing paths. A connection
 * that is not one MCP server, or an action that is not one MCP tool, has none.
 */

/**
 * The administrator's MCP limits for one caller (docs/managed-policy.md), or the home's with no
 * caller or no policy source.
 */
export function mcpPolicyFor(
  policyOf: ((caller?: IntegrationCaller) => McpPolicy) | undefined,
): (caller?: IntegrationCaller) => McpPolicy {
  return (caller) => policyOf?.(caller) ?? NO_MCP_POLICY;
}

/** Whether the policy denies this action's MCP tool on its server. */
export function mcpToolDenied(
  policy: McpPolicy,
  connection: Pick<IntegrationConnection, "mcpServer" | "splits">,
  spec: Pick<IntegrationActionSpec, "mcpTool">,
): boolean {
  const server = connection.mcpServer;
  if (!server || spec.mcpTool === undefined) return false;
  return namesOf(connection, spec.mcpTool).some((tool) =>
    toolDenied(policy.deniedMcpTools, server, tool),
  );
}

/**
 * Why the policy refuses a call on this connection, named `name`: its server
 * is not on every allowlist, or, given an action, its tool is denied.
 * Undefined for a call the policy allows.
 */
export function mcpRefusal(
  policy: McpPolicy,
  connection: Pick<IntegrationConnection, "mcpServer" | "splits">,
  name: string,
  spec?: Pick<IntegrationActionSpec, "mcpTool">,
): string | undefined {
  const server = connection.mcpServer;
  if (!server) return undefined;
  if (!serverAllowed(policy.allowedMcpServers, server)) return serverBlockedWords(name);
  if (spec && mcpToolDenied(policy, connection, spec))
    return toolDeniedWords(name, spec.mcpTool ?? "");
  return undefined;
}
