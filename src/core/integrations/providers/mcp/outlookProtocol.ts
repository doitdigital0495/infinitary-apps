import type { OutlookToolName } from "@shared/outlook";

/**
 * Private IPC protocol between the trusted Infinitary host process and the
 * packaged Outlook MCP child process (`./outlookMcpProcess.ts`).
 *
 * The child speaks MCP JSON-RPC 2.0 on the `mcp` channel and forwards only
 * the three allowed Outlook Graph operations on the `graph` channel. No
 * tokens, Secrets references, or Microsoft URLs cross this boundary.
 */

export type OutlookBridgeErrorCode =
  | "invalid"
  | "refused"
  | "signed_out"
  | "unavailable"
  | "outcome_unknown";

export type OutlookParentToChild =
  | { channel: "mcp"; message: unknown }
  | {
      channel: "graph-response";
      id: number;
      ok: true;
      text: string;
    }
  | {
      channel: "graph-response";
      id: number;
      ok: false;
      code: OutlookBridgeErrorCode;
      message: string;
    };

export type OutlookChildToParent =
  | { channel: "mcp"; message: unknown }
  | {
      channel: "graph-request";
      id: number;
      op: OutlookToolName;
      input: unknown;
    };
