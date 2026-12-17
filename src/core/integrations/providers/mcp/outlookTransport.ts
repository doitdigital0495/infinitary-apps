import type { JSONRPCMessage, Transport } from "@modelcontextprotocol/client";
import type { OutlookToolName } from "@shared/outlook";
import type { HostChildProcess, HostChildSpawner } from "../../../host";
import type {
  OutlookBridgeErrorCode,
  OutlookChildToParent,
  OutlookParentToChild,
} from "./outlookProtocol";

/**
 * `@modelcontextprotocol/client` Transport over Infinitary's private bound
 * `HostChildProcess` channel (`utilityProcess.fork` in Electron, `fork` in
 * Node tests). Demultiplexes MCP JSON-RPC messages and private Graph bridge
 * requests over the same kernel-bound IPC channel with zero TCP ports,
 * socket files, or token exposure to the child.
 */

export type OutlookBridgeHandler = (
  op: OutlookToolName,
  input: unknown,
) => Promise<
  { ok: true; text: string } | { ok: false; code: OutlookBridgeErrorCode; message: string }
>;

export class OutlookChildTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  private child: HostChildProcess | undefined;
  private closed = false;

  constructor(
    private readonly spawner: HostChildSpawner,
    private readonly handleGraph: OutlookBridgeHandler,
  ) {}

  get pid(): number | undefined {
    return this.child?.pid;
  }

  async start(): Promise<void> {
    if (this.child || this.closed) return;
    const child = this.spawner.spawn();
    this.child = child;
    child.onMessage((raw) => {
      if (this.closed || !raw || typeof raw !== "object") return;
      const envelope = raw as OutlookChildToParent;
      if (envelope.channel === "mcp") {
        this.onmessage?.(envelope.message as JSONRPCMessage);
        return;
      }
      if (envelope.channel === "graph-request") {
        const { id, op, input } = envelope;
        void this.handleGraph(op, input)
          .then((result) => {
            if (this.closed) return;
            const reply: OutlookParentToChild = result.ok
              ? { channel: "graph-response", id, ok: true, text: result.text }
              : {
                  channel: "graph-response",
                  id,
                  ok: false,
                  code: result.code,
                  message: result.message,
                };
            child.postMessage(reply);
          })
          .catch((error) => {
            if (this.closed) return;
            child.postMessage({
              channel: "graph-response",
              id,
              ok: false,
              code: "unavailable",
              message: error instanceof Error ? error.message : String(error),
            } satisfies OutlookParentToChild);
          });
      }
    });
    child.onExit((code) => {
      if (this.closed) return;
      this.closed = true;
      if (code !== 0 && code !== null) {
        this.onerror?.(new Error(`Outlook connector exited with status ${code}.`));
      }
      this.onclose?.();
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.closed || !this.child) {
      throw new Error("Outlook connector process is not running.");
    }
    this.child.postMessage({ channel: "mcp", message } satisfies OutlookParentToChild);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    this.child = undefined;
    child?.kill();
    this.onclose?.();
  }
}
