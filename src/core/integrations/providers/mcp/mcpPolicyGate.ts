import * as m from "@shared/i18n/messages.generated";
import {
  allowedWords,
  loaderSettings,
  type McpPolicy,
  type McpServerFacts,
  serverAllowed,
} from "@shared/mcpPolicy";
import type { IntegrationCaller } from "../../binding";
import type { HeldReason } from "../../heldWords";
import { followsLoopbackRule } from "./guardedFetch";
import { factsOf, parseRuns } from "./runs";
import type { McpSavedServer } from "./store";

/**
 * The administrator's MCP gates on a line and on a saved server: the allowlist
 * a line must match, and the reason a saved server is held and never started.
 * The loopback rule's address check is the computer's own, so it takes `restrict`.
 */
export function mcpPolicyGate(
  policyOf: (caller?: IntegrationCaller) => McpPolicy,
  restrict: () => boolean,
) {
  /**
   * Why the administrator's allowlist refuses a line, in the person's words,
   * or undefined while it allows it: a line setting PATH or a loader
   * variable, or a server no entry of some list names. A line this build
   * cannot read names no server an entry could match, so it is refused too.
   */
  const policyRefusal = (line: string, policy = policyOf()): string | undefined => {
    const lists = policy.allowedMcpServers;
    if (lists === null) return undefined;
    let facts: McpServerFacts | undefined;
    try {
      const runs = parseRuns(line);
      if (runs.kind === "program") {
        const named = loaderSettings([...Object.keys(runs.env), ...Object.keys(runs.keys)]);
        if (named.length > 0) return m.integrationsMcpPolicySetting({ names: named.join(", ") });
      }
      facts = factsOf(runs);
    } catch {
      facts = undefined;
    }
    if (facts && serverAllowed(lists, facts)) return undefined;
    const allowed = allowedWords(lists);
    return allowed.length === 0
      ? m.integrationsMcpPolicyNone()
      : m.integrationsMcpPolicyOnly({ servers: allowed.join(", ") });
  };
  /**
   * What holds a saved server listed and never started: the allowlist that
   * does not name it, or, on this computer, the loopback rule's address.
   */
  const heldByPolicy = (
    server: Pick<McpSavedServer, "runs" | "network">,
  ): HeldReason | undefined => {
    if (policyRefusal(server.runs) !== undefined) return "server-policy";
    if (!restrict() || server.network !== "local") return undefined;
    try {
      const runs = parseRuns(server.runs);
      return runs.kind === "address" && !followsLoopbackRule(new URL(runs.url))
        ? "loopback-policy"
        : undefined;
    } catch {
      return undefined;
    }
  };
  const heldWords = (server: Pick<McpSavedServer, "runs">, held: HeldReason) =>
    held === "server-policy"
      ? (policyRefusal(server.runs) ?? m.integrationsMcpBlockedDetail())
      : m.integrationsMcpLoopbackRule();
  return { policyRefusal, heldByPolicy, heldWords };
}

export const withHeld = (held: HeldReason | undefined) =>
  held === "server-policy" ? { blocked: true as const } : held ? { held } : {};
export const withFacts = (mcpServer: McpServerFacts | undefined) =>
  mcpServer ? { mcpServer } : {};
