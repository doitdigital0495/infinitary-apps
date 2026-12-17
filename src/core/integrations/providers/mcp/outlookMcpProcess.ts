import {
  OUTLOOK_MCP_TOOLS,
  type OutlookToolName,
  validateOutlookToolArguments,
} from "@shared/outlook";
import type { OutlookChildToParent, OutlookParentToChild } from "./outlookProtocol";

/**
 * Packaged local MCP child process for the Outlook read-and-draft connector
 * (docs/integrations.md, "Outlook").
 *
 * Security invariants:
 * - Holds zero tokens, Secrets references, or network credentials.
 * - Exposes only the shared `OUTLOOK_MCP_TOOLS` allowlist (`list_mail`,
 *   `read_mail`, and recipient-free `create_draft`) validated by the shared
 *   Zod schemas in `src/shared/outlook.ts`.
 * - Forwards validated tool calls exclusively over its bound parent IPC port.
 * - Exits non-zero immediately when launched without a bound parent IPC port.
 */

const PROTOCOL_VERSION = "2025-03-26";
const SERVER_INFO = { name: "infinitary-outlook-mcp", version: "1.0.0" };

type JsonRpcId = string | number;
type JsonRpcRequest = {
  jsonrpc?: unknown;
  id?: JsonRpcId;
  method?: unknown;
  params?: unknown;
};

type ParentPort = {
  send: (message: OutlookChildToParent) => void;
  listen: (listener: (message: OutlookParentToChild) => void) => void;
};

function detectParentPort(): ParentPort | undefined {
  const electronPort = (
    process as unknown as {
      parentPort?: {
        postMessage: (message: unknown) => void;
        on: (event: "message", listener: (event: { data: unknown }) => void) => void;
      };
    }
  ).parentPort;
  if (electronPort) {
    return {
      send: (message) => electronPort.postMessage(message),
      listen: (listener) =>
        electronPort.on("message", (event) => listener(event.data as OutlookParentToChild)),
    };
  }
  if (typeof process.send === "function") {
    const send = process.send.bind(process);
    process.on("disconnect", () => process.exit(0));
    return {
      send: (message) => {
        send(message);
      },
      listen: (listener) =>
        process.on("message", (message) => listener(message as OutlookParentToChild)),
    };
  }
  return undefined;
}

const detectedPort = detectParentPort();
if (!detectedPort) {
  process.exit(1);
}
const port: ParentPort = detectedPort;

let nextGraphId = 0;
const pendingGraph = new Map<
  number,
  (response: Extract<OutlookParentToChild, { channel: "graph-response" }>) => void
>();

function callParentBridge(
  op: OutlookToolName,
  input: Record<string, unknown>,
): Promise<Extract<OutlookParentToChild, { channel: "graph-response" }>> {
  const id = ++nextGraphId;
  return new Promise((resolve) => {
    pendingGraph.set(id, resolve);
    port.send({ channel: "graph-request", id, op, input });
  });
}

function sendMcp(message: Record<string, unknown>): void {
  port.send({ channel: "mcp", message });
}

async function handleMcpMessage(raw: unknown): Promise<void> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const req = raw as JsonRpcRequest;
  const method = typeof req.method === "string" ? req.method : undefined;
  const hasId = req.id !== undefined && req.id !== null;
  if (!method || !hasId) return;
  const id = req.id as JsonRpcId;

  const replyResult = (result: unknown) => {
    sendMcp({ jsonrpc: "2.0", id, result });
  };
  const replyError = (code: number, message: string, data?: unknown) => {
    sendMcp({
      jsonrpc: "2.0",
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    });
  };

  if (method === "initialize") {
    const requestedVersion =
      req.params && typeof req.params === "object" && !Array.isArray(req.params)
        ? (req.params as { protocolVersion?: unknown }).protocolVersion
        : undefined;
    replyResult({
      protocolVersion: typeof requestedVersion === "string" ? requestedVersion : PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
    return;
  }

  if (method === "ping") {
    replyResult({});
    return;
  }

  if (method === "tools/list") {
    replyResult({ tools: OUTLOOK_MCP_TOOLS });
    return;
  }

  if (method === "tools/call") {
    const params =
      req.params && typeof req.params === "object" && !Array.isArray(req.params)
        ? (req.params as Record<string, unknown>)
        : undefined;
    const toolName = typeof params?.name === "string" ? params.name : "";
    const validated = validateOutlookToolArguments(toolName, params?.arguments);
    if (!validated.ok) {
      replyResult({
        isError: true,
        content: [{ type: "text", text: validated.message }],
      });
      return;
    }
    const answer = await callParentBridge(validated.op, validated.input);
    if (answer.ok) {
      replyResult({
        content: [{ type: "text", text: answer.text }],
      });
      return;
    }
    // Propagate typed bridge faults (signed_out, outcome_unknown, unavailable) as JSON-RPC errors
    // so the host maps them to McpSignedOutError / IntegrationOutcomeUnknown cleanly.
    if (
      answer.code === "signed_out" ||
      answer.code === "outcome_unknown" ||
      answer.code === "unavailable"
    ) {
      replyError(-32000, answer.message, { outlookCode: answer.code });
      return;
    }
    replyResult({
      isError: true,
      content: [{ type: "text", text: answer.message }],
    });
    return;
  }

  replyError(-32601, `Method not found: ${method}`);
}

port.listen((envelope) => {
  if (!envelope || typeof envelope !== "object") return;
  if (envelope.channel === "mcp") {
    void handleMcpMessage(envelope.message);
    return;
  }
  if (envelope.channel === "graph-response") {
    const resolve = pendingGraph.get(envelope.id);
    if (resolve) {
      pendingGraph.delete(envelope.id);
      resolve(envelope);
    }
  }
});
