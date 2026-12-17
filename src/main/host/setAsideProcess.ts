import type { HostChildProcess, HostChildSpawner } from "@core/host";
import { utilityProcess } from "electron";

/**
 * Spawns an isolated Electron utility process with ignored stdio (`stdio: "ignore"`),
 * used for file-copy isolation (`setAsideProcess`, so closing a file handle never
 * drops the app's own SQLite locks) and for the packaged local Outlook MCP child
 * (`outlookMcpProcess`, bound exclusively to its private `parentPort` with no
 * inherited credentials). The packaged app keeps `runAsNode: false`, so Node's
 * own `fork` would start the whole app.
 */
export function createSetAsideProcessSpawner(
  entryPath: string,
  serviceName = "Infinitary File Copy",
): HostChildSpawner {
  return {
    spawn: (): HostChildProcess => {
      const child = utilityProcess.fork(entryPath, [], {
        serviceName,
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
