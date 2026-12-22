import { randomUUID } from "node:crypto";
import { PassThrough, type Readable } from "node:stream";
import type { HostChildProcess, HostChildSpawner } from "../host";
import { hostPlatform } from "../platform";
import { endGitRuns, GIT_RUN_ENV } from "./gitOrphans";
import type { GitChildMessage, GitFailure, GitParentMessage } from "./gitProtocol";
import { type GitRunOptions, type GitSink, startGit } from "./gitRun";

/**
 * One git process the host runs (`git.ts`), and its output: the whole of
 * stdout, at most `maxBuffer` bytes a stream. A failure carries `stdout`,
 * `stderr`, `cmd`, the exit `code`, the `signal` that ended it and
 * `killed` once the time limit stopped it, as `execFile`'s did; an abort
 * rejects with an `AbortError`.
 *
 * A run that can be stopped - a time limit or an abort signal - leads a
 * process group of its own, and a stop ends the whole group. Git starts
 * its remote helpers as its own children: `git remote-http` and the
 * `git-remote-http` under it for an http origin, `ssh` for an ssh one.
 * Stopping git alone left them running with no parent, holding the host's
 * connection until the host dropped it, two more for every stopped attempt
 * (INF-3158). A program that put itself in a session of its own, as git's
 * detached maintenance does, is not stopped. Windows has no process group
 * to signal: there a stop ends git alone.
 *
 * Where the host installed a starter (`installGitStarter`), one long-lived
 * process of its own starts git (`gitStarterProcess.ts`), so no start holds
 * this thread; with none, git starts from this process. A starter lost under
 * a run fails it as interrupted (`isGitInterrupted`).
 */
export function runGitProcess(
  file: string,
  args: readonly string[],
  options: {
    env: NodeJS.ProcessEnv;
    maxBuffer: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<string> {
  const { env, maxBuffer, timeoutMs, signal } = options;
  const cmd = [file, ...args].join(" ");
  const ownGroup = (Boolean(timeoutMs) || signal !== undefined) && hostPlatform() !== "win32";
  const run = { env, maxBuffer, ownGroup, ...(timeoutMs ? { timeoutMs } : {}) };
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(abortError(signal), { cmd, stdout: "", stderr: "" }));
      return;
    }
    if (starter) {
      starter.run(file, args, run, signal).then(resolve, reject);
      return;
    }
    const git = startGit(file, args, run);
    const onAbort = () => git.stop(signal ? abortError(signal) : undefined);
    signal?.addEventListener("abort", onAbort, { once: true });
    git.done.finally(() => signal?.removeEventListener("abort", onAbort)).then(resolve, reject);
  });
}

/** Git's stdout as it arrives, and how the run ended. */
export type GitStream = {
  stream: Readable;
  /** Rejects as `runGitProcess` does; settled before `stream` ends. */
  done: Promise<void>;
  stop: () => void;
};

/**
 * `runGitProcess` for output too large to hold: nothing of stdout is kept,
 * and git is read only as fast as `stream` is.
 */
export function streamGitProcess(
  file: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; cwd?: string },
): GitStream {
  const stream = new PassThrough();
  const sink: GitSink = (chunk, more) => {
    if (stream.destroyed) return;
    if (stream.write(chunk)) more();
    else stream.once("drain", more);
  };
  const run = {
    ...options,
    maxBuffer: 16 * 1024 * 1024,
    ownGroup: false,
  };
  const abort = new AbortController();
  let done: Promise<string>;
  let stop: () => void;
  if (starter) {
    done = starter.run(file, args, run, abort.signal, sink);
    stop = () => abort.abort();
  } else {
    ({ done, stop } = startGit(file, args, run, sink));
  }
  const ended = done.then(() => {});
  // The end of the stream is a later turn, so a reader hears a failure first.
  ended.finally(() => stream.end()).catch(() => {});
  return { stream, done: ended, stop: () => stop() };
}

/**
 * Hands every later start to a process `spawner` makes, started with the
 * first of them and again with the first after it ends; `undefined` starts
 * git from this process.
 */
export function installGitStarter(spawner: HostChildSpawner | undefined): void {
  starter?.close();
  starter = spawner ? new GitStarter(spawner) : undefined;
}

let starter: GitStarter | undefined;

/**
 * Whether the starter was lost under this run. Git may or may not have acted,
 * so the failure says nothing about the repository or the project's host.
 */
export function isGitInterrupted(caught: unknown): boolean {
  return (caught as { interrupted?: unknown } | undefined)?.interrupted === true;
}

/**
 * How long past a run's time limit, or its abort, the starter has to answer
 * before it is taken to be stuck: it stops git itself at the limit.
 */
export const STARTER_GRACE_MS = 5_000;

type Pending = {
  cmd: string;
  /** What `GIT_RUN_ENV` holds in this run's processes. */
  mark: string;
  ownGroup: boolean;
  signal: AbortSignal | undefined;
  pid: number | undefined;
  sink: GitSink | undefined;
  /** Set when this run's own time limit is what found the starter stuck. */
  overdue: boolean;
  /** Stops listening for the abort and clears the run's clocks. */
  release: () => void;
  resolve: (stdout: string) => void;
  reject: (error: Error) => void;
};

/** One starter process and the runs it holds; a later process shares none of them. */
type Child = { process: HostChildProcess; runs: Map<number, Pending> };

class GitStarter {
  private child: Child | undefined;
  private nextId = 0;
  private readonly name = randomUUID();

  constructor(private readonly spawner: HostChildSpawner) {}

  run(
    file: string,
    args: readonly string[],
    options: GitRunOptions,
    signal: AbortSignal | undefined,
    sink?: GitSink,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      this.child ??= this.spawn();
      const child = this.child;
      const id = ++this.nextId;
      const mark = `${this.name}.${id}`;
      const send = (message: GitParentMessage) => child.process.postMessage(message);
      const clocks: NodeJS.Timeout[] = [];
      const answerBy = (ms: number, overdue: boolean) =>
        clocks.push(setTimeout(() => this.stuck(child, id, overdue), ms));
      const onAbort = () => {
        send({ type: "abort", id });
        answerBy(STARTER_GRACE_MS, false);
      };
      send({
        type: "run",
        id,
        file,
        args,
        streamed: sink !== undefined,
        ...options,
        env: { ...options.env, [GIT_RUN_ENV]: mark },
      });
      child.runs.set(id, {
        cmd: [file, ...args].join(" "),
        mark,
        ownGroup: options.ownGroup,
        signal,
        pid: undefined,
        sink,
        overdue: false,
        release: () => {
          signal?.removeEventListener("abort", onAbort);
          for (const clock of clocks) clearTimeout(clock);
        },
        resolve,
        reject,
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (options.timeoutMs) answerBy(options.timeoutMs + STARTER_GRACE_MS, true);
    });
  }

  close(): void {
    this.child?.process.kill();
  }

  private spawn(): Child {
    const child: Child = { process: this.spawner.spawn(), runs: new Map() };
    child.process.onMessage((message) => this.answer(child, message as GitChildMessage));
    child.process.onExit(() => this.ended(child));
    return child;
  }

  private answer(child: Child, message: GitChildMessage): void {
    const run = child.runs.get(message.id);
    if (!run) return;
    if (message.type === "started") {
      run.pid = message.pid;
      return;
    }
    if (message.type === "chunk") {
      run.sink?.(Buffer.from(message.chunk), () =>
        child.process.postMessage({ type: "more", id: message.id } satisfies GitParentMessage),
      );
      return;
    }
    child.runs.delete(message.id);
    run.release();
    if (message.type === "done") run.resolve(message.stdout);
    else if (message.aborted && run.signal)
      run.reject(Object.assign(abortError(run.signal), message.error.fields));
    else run.reject(errorOf(message.error));
  }

  /** A stuck process may hear no polite request, so it is killed; `ended` does the rest. */
  private stuck(child: Child, id: number, overdue: boolean): void {
    const run = child.runs.get(id);
    if (!run) return;
    run.overdue ||= overdue;
    if (this.child === child) this.child = undefined;
    const { pid } = child.process;
    try {
      if (pid === undefined) child.process.kill();
      else process.kill(pid, "SIGKILL");
    } catch {
      // ESRCH: it has ended, and its exit is on the way.
    }
  }

  /**
   * A run in flight fails and is never started again, since git may already
   * have acted. Its git outlived the process that could stop it, so it is
   * ended here, before the failure is told.
   */
  private ended(child: Child): void {
    if (this.child === child) this.child = undefined;
    const runs = [...child.runs.values()];
    child.runs.clear();
    for (const run of runs) {
      run.release();
      if (run.pid !== undefined) {
        try {
          process.kill(run.ownGroup ? -run.pid : run.pid, "SIGTERM");
        } catch {
          // ESRCH: it has already ended.
        }
      }
    }
    const told = () => {
      for (const run of runs) {
        const error = run.signal?.aborted
          ? abortError(run.signal)
          : Object.assign(new Error(`Command failed: ${run.cmd}\nThe process running git ended.`), {
              code: null,
              killed: run.overdue,
              signal: run.overdue ? "SIGTERM" : null,
            });
        run.reject(
          Object.assign(error, { cmd: run.cmd, stdout: "", stderr: "", interrupted: true }),
        );
      }
    };
    endGitRuns(new Set(runs.map((run) => run.mark)))
      .catch((error) => {
        console.warn(`[git] could not look for what its ended process left: ${String(error)}`);
      })
      .then(told);
  }
}

function errorOf({ name, message, fields }: GitFailure): Error {
  const kinds: Record<string, ErrorConstructor> = { RangeError, TypeError };
  const Kind = kinds[name] ?? Error;
  return Object.assign(new Kind(message), fields);
}

function abortError(signal: AbortSignal): Error {
  return Object.assign(new Error("The operation was aborted", { cause: signal.reason }), {
    name: "AbortError",
    code: "ABORT_ERR",
  });
}
