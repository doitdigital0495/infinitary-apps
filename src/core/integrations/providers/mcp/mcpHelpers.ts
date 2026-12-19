import { extractWWWAuthenticateParams } from "@modelcontextprotocol/client";
import type { UseState } from "../../../secrets/requests";
import type { IntegrationKeys } from "../../secrets";
import { type McpRuns, parseRuns } from "./runs";
import type { McpChallenge } from "./signIn";
import type { McpSavedServer } from "./store";

/** What a server's 401 said about its sign-in (RFC 9728 §5.1). */
export function challengeOf(response: Response): McpChallenge {
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
  return { ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}), ...(scope ? { scope } : {}) };
}

/** Every kept key's reference the lines name; undefined when a line cannot be read, since it might name any. */
export function namedRefs(
  servers: readonly Pick<McpSavedServer, "runs">[],
): Set<string> | undefined {
  const named = new Set<string>();
  for (const server of servers) {
    let runs: McpRuns;
    try {
      runs = parseRuns(server.runs);
    } catch {
      return undefined;
    }
    if (runs.kind === "program") for (const ref of Object.values(runs.keys)) named.add(ref);
  }
  return named;
}

export function keptWords(state: UseState, name: string, keys: IntegrationKeys): string {
  switch (state) {
    case "denied":
      // i18n-exempt: words served to the crew, which stay English
      return `You did not allow ${name} its keys, so it did not start.`;
    case "cancelled":
      // i18n-exempt: words served to the crew, which stay English
      return `${name} did not start: its start was cancelled before it had its keys.`;
    case "expired":
      // i18n-exempt: words served to the crew, which stay English
      return `${name} did not start: nobody answered whether it may have its keys.`;
    case "unavailable":
      // i18n-exempt: words served to the crew, which stay English
      return keys.shown()
        ? // i18n-exempt: words served to the crew, which stay English
          `${name} could not get its keys: Secrets is locked, or a key is no longer there. Unlock Secrets in Settings → Secrets, or remove ${name} and add it again.`
        : // i18n-exempt: words served to the crew, which stay English
          `${name} keeps its keys in Secrets, which this computer does not offer, so it cannot start here.`;
    default:
      // i18n-exempt: words served to the crew, which stay English
      return `${name} did not start: a key or your decisions changed while it waited. Try again.`;
  }
}
