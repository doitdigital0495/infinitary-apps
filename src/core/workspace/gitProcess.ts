import { join } from "node:path";
import { PassThrough, type Readable } from "node:stream";
import type { HostChildProcess, HostChildSpawner } from "../host";
import { windowsJobs } from "../placed/windowsProcesses";
import { hostPlatform } from "../platform";
import type { GitChildMessage, GitFailure, GitParentMessage } from "./gitProtocol";
import { type GitRunOptions, type GitSink, pastDeadline, startGit, timedOut } from "./gitRun";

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
 * this thread; with none, git starts from this process. So does a run the
 * starter says nothing can hold back (`gateFor`). A starter lost under a run
 * fails it as interrupted (`isGitInterrupted`).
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
    startHere(file, args, run, signal).done.then(resolve, reject);
  });
}

/** A run started from this process. */
function startHere(
  file: string,
  args: readonly string[],
  options: GitRunOptions,
  signal: AbortSignal | undefined,
  sink?: GitSink,
): { done: Promise<string>; stop: () => void } {
  const git = startGit(file, args, options, sink);
  const onAbort = () => git.stop(signal ? abortError(signal) : undefined);
  signal?.addEventListener("abort", onAbort, { once: true });
  const done = git.done.finally(() => signal?.removeEventListener("abort", onAbort));
  return { done, stop: git.stop };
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
    ({ done, stop } = startHere(file, args, run, undefined, sink));
  }
  const ended = done.then(() => {});
  // The end of the stream is a later turn, so a reader hears a failure first.
  ended.finally(() => stream.end()).catch(() => {});
  return { stream, done: ended, stop: () => stop() };
}

/** Where this build keeps the program that holds each git back: beside the load supervisor. */
export function gitGateLocation(app: {
  packaged: boolean;
  appDir: string;
  resourcesDir: string;
}): string {
  const folder = app.packaged ? app.resourcesDir : join(app.appDir, "vendor");
  return join(folder, "load-bin", "infinitary-git-gate");
}

/**
 * Hands every later start to a process `spawner` makes, started with the
 * first of them and again with the first after it ends; `undefined` starts
 * git from this process. `gate` is the program it holds each git back with
 * on a Mac and Linux (`gitGateLocation`).
 */
export function installGitStarter(spawner: HostChildSpawner | undefined, gate?: string): void {
  starter?.close();
  starter = spawner ? new GitStarter(spawner, gate) : undefined;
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
  signal: AbortSignal | undefined;
  pid: number | undefined;
  deadline?: number;
  sink: GitSink | undefined;
  /** Whether the starter was told to start it: before that, no git ran. */
  sent: boolean;
  /** Starts it from this process instead, nothing being able to hold it back. */
  here: () => void;
  /** Set when this run's own time limit is what found the starter stuck. */
  overdue: boolean;
  /** Stops listening for the abort and clears the run's clocks. */
  release: () => void;
  resolve: (stdout: string) => void;
  reject: (error: Error) => void;
};

/** One starter process and the runs it holds; a later process shares none of them. */
type Child = {
  process: HostChildProcess;
  runs: Map<number, Pending>;
  /** On Windows, the job the process leads. */
  job?: { pid: number; started: string };
};

class GitStarter {
  private child: Child | undefined;
  private nextId = 0;

  constructor(
    private readonly spawner: HostChildSpawner,
    private readonly gate: string | undefined,
  ) {}

  run(
    file: string,
    args: readonly string[],
    options: GitRunOptions,
    signal: AbortSignal | undefined,
    sink?: GitSink,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const cmd = [file, ...args].join(" ");
      const submitted = Date.now();
      let child: Child;
      try {
        this.child ??= this.spawn();
        child = this.child;
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        // i18n-exempt: an error's detail, beside git's own words
        const detail = `The process that starts git could not be started (${why}); no git ran.`;
        reject(interrupted({ cmd, signal, overdue: false, sent: false }, detail));
        return;
      }
      const id = ++this.nextId;
      const send = (message: GitParentMessage) => child.process.postMessage(message);
      const deadline = options.timeoutMs ? { deadline: submitted + options.timeoutMs } : {};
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
        ...deadline,
        ...(this.gate && hostPlatform() !== "win32" ? { gate: this.gate } : {}),
      });
      child.runs.set(id, {
        cmd,
        ...deadline,
        sent: false,
        here: () => {
          const failed = { cmd, stdout: "", stderr: "" };
          if (signal?.aborted) {
            reject(Object.assign(abortError(signal), failed));
            return;
          }
          if (pastDeadline(deadline)) {
            reject(timedOut(cmd));
            return;
          }
          // The one time limit runs from submission, the wait for the starter included.
          const rest = deadline.deadline
            ? { ...options, timeoutMs: deadline.deadline - Date.now() }
            : options;
          // Inside a promise, so a start that throws fails this run.
          new Promise<string>((done) => done(startHere(file, args, rest, signal, sink).done)).then(
            resolve,
            reject,
          );
        },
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
      if (!this.own(child)) {
        child.runs.delete(message.id);
        run.release();
        child.process.postMessage({ type: "abort", id: message.id } satisfies GitParentMessage);
        // i18n-exempt: an error's detail, beside git's own words
        run.reject(
          interrupted(run, "The process that starts git could not be put in a job; no git ran."),
        );
        return;
      }
      if (pastDeadline(run)) {
        child.runs.delete(message.id);
        run.release();
        child.process.postMessage({ type: "abort", id: message.id } satisfies GitParentMessage);
        run.reject(Object.assign(timedOut(run.cmd), { unsent: true }));
        return;
      }
      run.sent = true;
      child.process.postMessage({ type: "go", id: message.id } satisfies GitParentMessage);
      return;
    }
    if (message.type === "ungated") {
      child.runs.delete(message.id);
      run.release();
      run.here();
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
    else {
      // Never told to go and out of time: nothing ran, so nothing was sent.
      const held = !run.sent && pastDeadline(run) ? { unsent: true } : {};
      run.reject(Object.assign(errorOf(message.error), held));
    }
  }

  /**
   * Windows: every program a process in a job starts is in the job too, so
   * the starter leads one before it is told to start a git. False where the
   * job could not be made, and then none starts.
   */
  private own(child: Child): boolean {
    if (child.job || hostPlatform() !== "win32") return true;
    const { pid } = child.process;
    const started = pid === undefined ? undefined : windowsJobs.lead(pid);
    if (pid === undefined || !started) return false;
    child.job = { pid, started };
    return true;
  }

  /**
   * A stuck process may hear no polite request, so it is killed, and its runs
   * are settled now: its exit is not waited for.
   */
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
    this.ended(child);
  }

  /**
   * A run in flight fails and is never started again, since git may already
   * have acted. Its git outlived the process that could stop it, so it is
   * ended here, before the failure is told: by its process group, or on
   * Windows by the job.
   */
  private ended(child: Child): void {
    if (this.child === child) this.child = undefined;
    const runs = [...child.runs.values()];
    child.runs.clear();
    // Only with a run in flight, so git's own detached upkeep outlives an idle end.
    if (runs.length > 0 && child.job) windowsJobs.end(child.job.pid, child.job.started);
    for (const run of runs) {
      run.release();
      if (run.pid !== undefined) {
        try {
          process.kill(-run.pid, "SIGTERM");
        } catch {
          // ESRCH: it has already ended.
        }
      }
      // i18n-exempt: an error's detail, beside git's own words
      run.reject(interrupted(run, "The process running git ended."));
    }
  }
}

/**
 * The failure of a run its starter could not carry out, or an abort's where
 * one asked first. `unsent` says no git ran, so nothing was sent anywhere.
 */
function interrupted(
  run: Pick<Pending, "cmd" | "signal" | "overdue" | "sent">,
  why: string,
): Error {
  const error = run.signal?.aborted
    ? abortError(run.signal)
    : Object.assign(new Error(`Command failed: ${run.cmd}\n${why}`), {
        code: null,
        killed: run.overdue,
        signal: run.overdue ? "SIGTERM" : null,
      });
  const failed = { cmd: run.cmd, stdout: "", stderr: "", interrupted: true, unsent: !run.sent };
  return Object.assign(error, failed);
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
