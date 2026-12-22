import type { GitChildMessage, GitFailure, GitParentMessage } from "./gitProtocol";
import { type GitRun, startGit } from "./gitRun";

/**
 * The entry of the process that starts git for the app (`gitProcess.ts`).
 * A start copies the starting process's memory map and waits for the child
 * to begin, so it costs the app's main thread more the more memory the app
 * holds; this process holds almost none.
 *
 * It runs under Electron's `utilityProcess` in the app and under a plain
 * `fork` in tests, so it speaks to whichever parent port it was given.
 */

type Port = {
  send: (message: GitChildMessage) => void;
  listen: (listener: (message: GitParentMessage) => void) => void;
};

function parentPort(): Port {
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
        electronPort.on("message", (event) => listener(event.data as GitParentMessage)),
    };
  }
  if (process.send) {
    const send = process.send.bind(process);
    return {
      send: (message) => {
        send(message);
      },
      listen: (listener) =>
        process.on("message", (message) => listener(message as GitParentMessage)),
    };
  }
  throw new Error("the git process has no parent to answer");
}

const port = parentPort();
const running = new Map<number, GitRun>();
/** One for each abort: its run writes the command's output onto it. */
class AbortedByApp extends Error {}

const failureOf = (error: unknown): GitFailure => {
  const { name, message } = error as Error;
  return { name, message, fields: { ...(error as object) } };
};

port.listen((message) => {
  if (message.type === "abort") {
    running.get(message.id)?.stop(new AbortedByApp());
    return;
  }
  const { id, file, args } = message;
  const failed = (error: unknown): void => {
    running.delete(id);
    port.send({
      type: "failed",
      id,
      aborted: error instanceof AbortedByApp,
      error: failureOf(error),
    });
  };
  let run: GitRun;
  try {
    run = startGit(file, args, message);
  } catch (error) {
    failed(error);
    return;
  }
  running.set(id, run);
  port.send({ type: "started", id, pid: run.pid });
  run.done.then((stdout) => {
    running.delete(id);
    port.send({ type: "done", id, stdout });
  }, failed);
});
