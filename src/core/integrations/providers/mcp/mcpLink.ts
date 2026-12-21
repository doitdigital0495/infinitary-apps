import { randomUUID } from "node:crypto";
import {
  Client,
  type McpSubscription,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import * as m from "@shared/i18n/messages.generated";
import { INTEGRATION_KIND_NAMES } from "@shared/integrations";
import { McpAddressError } from "./guardedFetch";
import { clip, clipStart } from "./mcpActions";
import { OutlookGraphError } from "./outlookGraph";
import { OutlookSignInError } from "./outlookSignIn";
import { McpRunsError } from "./runs";
import { McpSignInError } from "./signIn";
import type { McpSavedServer } from "./store";

/**
 * One MCP server's link while it runs - its client, the changes it was told
 * of and the subscription that hears them - and the words a link that could
 * not connect gives. Which links run, and when they start and stop, stays
 * the binding's (`mcpIntegration.ts`); a link holds no state beyond itself.
 */

/** Changes kept for looks; a look whose cursor is older starts again from now. */
const CHANGES_KEPT = 500;
/** Lines of a failed program's own words shown when it stops before answering. */
const STDERR_LINES = 4;

/** A server's program or connection while it runs. */
export type Link = {
  client: Client;
  /** A new one each time the server starts, or its change stream drops: a cursor from another missed changes. */
  generation: string;
  seq: number;
  changes: { seq: number; uri: string }[];
  /** The resources it was asked to tell about, for this generation. */
  listening: boolean;
  subscription?: McpSubscription;
  idle?: ReturnType<typeof setTimeout>;
  /** The end of what the program wrote to stderr, for the words when it fails to start. */
  stderr: string;
  closed: boolean;
  /** Authorization identity of the sign-in that opened this link, if signed in. */
  auth?: string;
  /** It reaches Slack's MCP server, whose refusals have words of their own. */
  slack?: true;
};

/** A server could not be reached or started; the message says why in the person's words. */
export class McpConnectError extends Error {}

/** A server's sign-in ended: the person signs in again in Settings. */
export class McpSignedOutError extends McpConnectError {}

export const newLink = (version: string): Link => {
  const client = new Client(
    { name: "infinitary", version },
    { versionNegotiation: { mode: "auto" } },
  );
  const link: Link = {
    client,
    generation: randomUUID().slice(0, 8),
    seq: 0,
    changes: [],
    listening: false,
    stderr: "",
    closed: false,
  };
  client.setNotificationHandler("notifications/resources/updated", (notification) => {
    link.seq += 1;
    link.changes.push({ seq: link.seq, uri: notification.params.uri });
    if (link.changes.length > CHANGES_KEPT) link.changes.shift();
  });
  client.onclose = () => {
    link.closed = true;
    clearTimeout(link.idle);
  };
  return link;
};

/** Ask the server to tell about every resource it listed, once for each start. */
export const listen = async (server: McpSavedServer, link: Link) => {
  if (link.listening) return;
  const uris = server.resources.map((resource) => resource.uri);
  if (link.client.getProtocolEra() === "modern") {
    const subscription = await link.client.listen({ resourceSubscriptions: uris });
    link.subscription = subscription;
    void subscription.closed.then((how) => {
      if (how === "local" || link.subscription !== subscription) return;
      // The stream dropped: changes since are not known, so a look starts again.
      link.subscription = undefined;
      link.listening = false;
      link.generation = randomUUID().slice(0, 8);
    });
  } else {
    for (const uri of uris) await link.client.subscribeResource({ uri });
  }
  link.listening = true;
};

/**
 * The library's verdict on a probe that heard no answer with its own id
 * within `wait`; a later request's timeout carries the 60 s default instead.
 */
export function isProbeTimeout(error: unknown, wait: number): boolean {
  if (!SdkError.isInstance(error) || error.code !== SdkErrorCode.RequestTimeout) return false;
  const data = error.data as { timeout?: unknown } | undefined;
  return data?.timeout === wait;
}

export function wordsOf(error: unknown, link?: Link): string {
  if (
    error instanceof McpAddressError ||
    error instanceof McpRunsError ||
    error instanceof McpConnectError ||
    error instanceof McpSignInError ||
    error instanceof OutlookSignInError ||
    error instanceof OutlookGraphError
  )
    return error.message;
  if (
    error instanceof UnauthorizedError ||
    (SdkHttpError.isInstance(error) && [401, 403].includes(error.status))
  )
    return `The server asks for a sign-in, which an ${INTEGRATION_KIND_NAMES.mcp} added here cannot give yet.`;
  if (SdkHttpError.isInstance(error) && error.status === 404)
    return "Nothing answers at that address.";
  // Slack answers 400 to every request from an app whose MCP switch is off.
  if (link?.slack && SdkHttpError.isInstance(error) && error.status === 400)
    return m.integrationsSlackMcpOff();
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return "That program could not be found on this computer.";
  if (code && /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/.test(code))
    return "The server's certificate could not be verified.";
  if (
    code &&
    ["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ECONNRESET", "ETIMEDOUT"].includes(code)
  )
    return "The server could not be reached.";
  // Its last few lines, since a program's last line alone is often only where its log went.
  const said = (link?.stderr ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-STDERR_LINES)
    .join(" ");
  if (said) return `The program stopped before it answered. It said: ${clipStart(said, 400)}`;
  const message = error instanceof Error ? error.message : String(error);
  return `The server did not answer as an MCP server: ${clip(message, 200)}`;
}
