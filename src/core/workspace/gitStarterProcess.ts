import { hostPlatform } from "../platform";
import type { GitChildMessage, GitFailure, GitParentMessage } from "./gitProtocol";
import {
  type GitRun,
  type GitRunOptions,
  gateFor,
  pastDeadline,
  startGit,
  timedOut,
} from "./gitRun";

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
const running = new Map<number, Pick<GitRun, "stop">>();
/** What lets each run the app has not yet said `go` to start its program. */
const held = new Map<number, () => void>();
/** A streamed run's `more`, until the app asks for the next chunk. */
const waiting = new Map<number, () => void>();
/** One for each abort: its run writes the command's output onto it. */
class AbortedByApp extends Error {}

const failureOf = (error: unknown): GitFailure => {
  const { name, message } = error as Error;
  return { name, message, fields: { ...(error as object) } };
};

port.listen((message) => {
  if (message.type === "more") {
    waiting.get(message.id)?.();
    return;
  }
  if (message.type === "go") {
    held.get(message.id)?.();
    held.delete(message.id);
    return;
  }
  if (message.type === "abort") {
    running.get(message.id)?.stop(new AbortedByApp());
    return;
  }
  const { id, file, args, streamed } = message;
  const ended = () => {
    running.delete(id);
    held.delete(id);
    waiting.delete(id);
  };
  const failed = (error: unknown): void => {
    ended();
    port.send({
      type: "failed",
      id,
      aborted: error instanceof AbortedByApp,
      error: failureOf(error),
    });
  };
  const begin = (options: GitRunOptions): GitRun | undefined => {
    if (pastDeadline(options)) {
      failed(timedOut([file, ...args].join(" ")));
      return undefined;
    }
    let run: GitRun;
    try {
      run = startGit(
        file,
        args,
        options,
        streamed
          ? (chunk, more) => {
              waiting.set(id, more);
              port.send({ type: "chunk", id, chunk });
            }
          : undefined,
      );
    } catch (error) {
      failed(error);
      return undefined;
    }
    running.set(id, run);
    run.done.then((stdout) => {
      ended();
      port.send({ type: "done", id, stdout });
    }, failed);
    return run;
  };
  if (hostPlatform() === "win32") {
    // No program waits to be let go there: none starts until the app, which
    // puts this process in a job first, says so.
    running.set(id, {
      stop: (why) => failed(Object.assign(why as Error, { cmd: [file, ...args].join(" ") })),
    });
    held.set(id, () => begin(message));
    port.send({ type: "started", id, pid: undefined });
    return;
  }
  // Looked up here, since a folder of the search path may be slow to answer.
  const gate = gateFor(message.gate, file, message.env.PATH, message.cwd);
  if (!gate) {
    port.send({ type: "ungated", id });
    return;
  }
  const run = begin({ ...message, gate });
  if (!run) return;
  held.set(id, run.go);
  port.send({ type: "started", id, pid: run.pid });
});
