import { createInterface } from "node:readline";
import type { OutlookChildToParent, OutlookParentToChild } from "./outlookProtocol";

/**
 * Packaged local MCP child process for the Outlook read-and-draft connector
 * (docs/integrations.md, "Outlook").
 *
 * Imports only Node built-ins so both Electron `utilityProcess.fork` (bundled
 * into `out/main/outlookMcpProcess.js`) and direct Node `forkChildProcess` in
 * tests can run it with zero external `node` binary or alias setup.
 *
 * Security invariants:
 * - Holds zero tokens, Secrets references, or network credentials.
 * - Exposes only `list_mail`, `read_mail`, and recipient-free `create_draft`.
 * - Forwards validated tool calls exclusively over its bound parent IPC port.
 * - If launched standalone over stdio without a bound parent bridge, lists the
 *   three tools and fails closed on every `tools/call`.
 */

const PROTOCOL_VERSION = "2025-03-26";
const SERVER_INFO = { name: "infinitary-outlook-mcp", version: "1.0.0" };

const FOLDERS = new Set(["inbox", "drafts", "sentitems"]);
const LIST_LIMIT_MAX = 25;
const LIST_LIMIT_DEFAULT = 10;
const LIST_SKIP_MAX = 500;
const SUBJECT_MAX = 255;
const BODY_MAX = 32_000;
const MESSAGE_ID_RE = /^[A-Za-z0-9_+-]+={0,2}$/;
const MESSAGE_ID_MAX = 512;

// i18n-exempt: MCP protocol tool definitions served to models, which stay English
const TOOLS = [
  {
    name: "list_mail",
    title: "List Outlook mail",
    description:
      "List recent messages from the signed-in Outlook account's Inbox, Drafts, or Sent Items folder. Returns bounded metadata and body previews only; use read_mail with a returned message_id to read one message.",
    annotations: {
      title: "List Outlook mail",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        folder: {
          type: "string",
          enum: ["inbox", "drafts", "sentitems"],
          default: "inbox",
          description: "Folder to list: inbox, drafts, or sentitems.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: LIST_LIMIT_MAX,
          default: LIST_LIMIT_DEFAULT,
          description: `Maximum messages to return (1-${LIST_LIMIT_MAX}).`,
        },
        skip: {
          type: "integer",
          minimum: 0,
          maximum: LIST_SKIP_MAX,
          default: 0,
          description: `Number of messages to skip for paging (0-${LIST_SKIP_MAX}).`,
        },
      },
    },
  },
  {
    name: "read_mail",
    title: "Read an Outlook message",
    description:
      "Read one message from the signed-in Outlook account by its message_id from list_mail. Returns bounded plain text and metadata only; never fetches attachments.",
    annotations: {
      title: "Read an Outlook message",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["message_id"],
      properties: {
        message_id: {
          type: "string",
          minLength: 1,
          maxLength: MESSAGE_ID_MAX,
          pattern: "^[A-Za-z0-9_+-]+={0,2}$",
          description: "Message ID returned by list_mail.",
        },
      },
    },
  },
  {
    name: "create_draft",
    title: "Save an Outlook draft",
    description:
      "Save a new recipient-free plain-text draft in the signed-in Outlook account's Drafts folder. Takes subject and plain text body only; rejects recipients, attachments, and sending.",
    annotations: {
      title: "Save an Outlook draft",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["subject", "body"],
      properties: {
        subject: {
          type: "string",
          minLength: 1,
          maxLength: SUBJECT_MAX,
          description: "Single-line draft subject.",
        },
        body: {
          type: "string",
          minLength: 1,
          maxLength: BODY_MAX,
          description: "Plain-text draft body.",
        },
      },
    },
  },
] as const;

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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function validateToolArguments(
  name: string,
  raw: unknown,
):
  | { ok: true; op: "list_mail" | "read_mail" | "create_draft"; input: Record<string, unknown> }
  | { ok: false; message: string } {
  const args = asRecord(raw);
  // i18n-exempt: MCP tool validation error served to models
  if (!args) return { ok: false, message: "Tool arguments must be a JSON object." };

  if (name === "list_mail") {
    for (const key of Object.keys(args)) {
      if (key !== "folder" && key !== "limit" && key !== "skip") {
        // i18n-exempt: MCP tool validation error served to models
        return { ok: false, message: `Unsupported list_mail parameter: ${key}.` };
      }
    }
    const folder = args.folder === undefined ? "inbox" : args.folder;
    if (typeof folder !== "string" || !FOLDERS.has(folder)) {
      // i18n-exempt: MCP tool validation error served to models
      return { ok: false, message: "folder must be one of inbox, drafts, or sentitems." };
    }
    const limit = args.limit === undefined ? LIST_LIMIT_DEFAULT : args.limit;
    if (
      typeof limit !== "number" ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > LIST_LIMIT_MAX
    ) {
      // i18n-exempt: MCP tool validation error served to models
      return { ok: false, message: `limit must be an integer between 1 and ${LIST_LIMIT_MAX}.` };
    }
    const skip = args.skip === undefined ? 0 : args.skip;
    if (typeof skip !== "number" || !Number.isInteger(skip) || skip < 0 || skip > LIST_SKIP_MAX) {
      // i18n-exempt: MCP tool validation error served to models
      return { ok: false, message: `skip must be an integer between 0 and ${LIST_SKIP_MAX}.` };
    }
    return { ok: true, op: "list_mail", input: { folder, limit, skip } };
  }

  if (name === "read_mail") {
    for (const key of Object.keys(args)) {
      if (key !== "message_id") {
        // i18n-exempt: MCP tool validation error served to models
        return { ok: false, message: `Unsupported read_mail parameter: ${key}.` };
      }
    }
    const messageId = args.message_id;
    if (
      typeof messageId !== "string" ||
      messageId.length < 1 ||
      messageId.length > MESSAGE_ID_MAX ||
      !MESSAGE_ID_RE.test(messageId)
    ) {
      // i18n-exempt: MCP tool validation error served to models
      return {
        ok: false,
        message: "message_id must be a valid message ID returned by list_mail.",
      };
    }
    return { ok: true, op: "read_mail", input: { message_id: messageId } };
  }

  if (name === "create_draft") {
    for (const key of Object.keys(args)) {
      if (key !== "subject" && key !== "body") {
        // i18n-exempt: MCP tool validation error served to models
        return {
          ok: false,
          message: `create_draft accepts only subject and plain-text body; rejected parameter ${key}.`,
        };
      }
    }
    const subject = typeof args.subject === "string" ? args.subject.trim() : "";
    if (!subject || subject.length > SUBJECT_MAX || /[\r\n]/.test(subject)) {
      // i18n-exempt: MCP tool validation error served to models
      return {
        ok: false,
        message: `subject must be a single non-empty line up to ${SUBJECT_MAX} characters.`,
      };
    }
    const body = args.body;
    if (typeof body !== "string" || body.length < 1 || body.length > BODY_MAX) {
      // i18n-exempt: MCP tool validation error served to models
      return {
        ok: false,
        message: `body must be a non-empty plain-text string up to ${BODY_MAX} characters.`,
      };
    }
    return { ok: true, op: "create_draft", input: { subject, body } };
  }

  // i18n-exempt: MCP tool validation error served to models
  return {
    ok: false,
    message: `Unsupported tool ${name}. Only list_mail, read_mail, and create_draft are allowed.`,
  };
}

const port = detectParentPort();
let nextGraphId = 0;
const pendingGraph = new Map<
  number,
  (response: Extract<OutlookParentToChild, { channel: "graph-response" }>) => void
>();

function callParentBridge(
  op: "list_mail" | "read_mail" | "create_draft",
  input: Record<string, unknown>,
): Promise<Extract<OutlookParentToChild, { channel: "graph-response" }>> {
  if (!port) {
    return Promise.resolve({
      channel: "graph-response",
      id: 0,
      ok: false,
      code: "refused",
      // i18n-exempt: MCP protocol standalone refusal served to callers, which stays English
      message:
        "Outlook connector must be launched by Infinitary with a bound credential bridge; no tokens are available in standalone mode.",
    });
  }
  const id = ++nextGraphId;
  return new Promise((resolve) => {
    pendingGraph.set(id, resolve);
    port.send({ channel: "graph-request", id, op, input });
  });
}

function sendMcp(message: Record<string, unknown>): void {
  if (port) {
    port.send({ channel: "mcp", message });
  } else {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  }
}

async function handleMcpMessage(raw: unknown): Promise<void> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const req = raw as JsonRpcRequest;
  const method = typeof req.method === "string" ? req.method : undefined;
  const hasId = req.id !== undefined && req.id !== null;
  if (!method) return;

  // Notifications carry no id and expect no response.
  if (!hasId) return;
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
    replyResult({ tools: TOOLS });
    return;
  }

  if (method === "tools/call") {
    const params = asRecord(req.params);
    const toolName = typeof params?.name === "string" ? params.name : "";
    const validated = validateToolArguments(toolName, params?.arguments);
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

if (port) {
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
} else {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      void handleMcpMessage(parsed);
    } catch {
      sendMcp({
        jsonrpc: "2.0",
        id: null,
        // i18n-exempt: JSON-RPC 2.0 standard error phrase
        error: { code: -32700, message: "Parse error" },
      });
    }
  });
}
