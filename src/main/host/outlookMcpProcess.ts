import type { HostChildProcess, HostChildSpawner } from "@core/host";
import { utilityProcess } from "electron";

/**
 * Spawns the packaged Outlook read-and-draft MCP child inside an Electron
 * utility process (`src/core/integrations/providers/mcp/outlookMcpProcess.ts`).
 *
 * The packaged app keeps `runAsNode: false` and `onlyLoadAppFromAsar: true`,
 * so spawning through `utilityProcess.fork` avoids needing a system `node`
 * binary and binds the MCP + Graph bridge exclusively to this child's private
 * `parentPort` with no TCP port, socket file, or inherited credentials.
 */
export function createOutlookMcpProcessSpawner(entryPath: string): HostChildSpawner {
  return {
    spawn: (): HostChildProcess => {
      const child = utilityProcess.fork(entryPath, [], {
        // i18n-exempt: Electron utility process service name
        serviceName: "Infinitary Outlook MCP",
        stdio: "ignore",
      });
      let exited = false;
      const exitListeners: ((code: number | null) => void)[] = [];
      child.once("exit", (code) => {
        exited = true;
        for (const listener of exitListeners) listener(code);
      });
      return {
        get pid() {
          return child.pid;
        },
        postMessage: (message) => {
          if (!exited) child.postMessage(message);
        },
        onMessage: (listener) => child.on("message", listener),
        onExit: (listener) => {
          exitListeners.push(listener);
        },
        kill: () => {
          if (!exited) child.kill();
        },
      };
    },
  };
}
