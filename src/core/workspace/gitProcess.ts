import type { HostChildProcess, HostChildSpawner } from "../host";
import { hostPlatform } from "../platform";
import type { GitChildMessage, GitFailure, GitParentMessage } from "./gitProtocol";
import { type GitRunOptions, startGit } from "./gitRun";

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
 * process of its own starts every git (`gitStarterProcess.ts`), so no start
 * holds this thread; with none, git starts from this process.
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

type Pending = {
  cmd: string;
  ownGroup: boolean;
  signal: AbortSignal | undefined;
  onAbort: () => void;
  pid: number | undefined;
  resolve: (stdout: string) => void;
  reject: (error: Error) => void;
};

/** One starter process and the runs it holds; a later process shares none of them. */
type Child = { process: HostChildProcess; runs: Map<number, Pending> };

class GitStarter {
  private child: Child | undefined;
  private nextId = 0;

  constructor(private readonly spawner: HostChildSpawner) {}

  run(
    file: string,
    args: readonly string[],
    options: GitRunOptions,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      this.child ??= this.spawn();
      const child = this.child;
      const id = ++this.nextId;
      const send = (message: GitParentMessage) => child.process.postMessage(message);
      const onAbort = () => send({ type: "abort", id });
      send({ type: "run", id, file, args, ...options });
      child.runs.set(id, {
        cmd: [file, ...args].join(" "),
        ownGroup: options.ownGroup,
        signal,
        onAbort,
        pid: undefined,
        resolve,
        reject,
      });
      signal?.addEventListener("abort", onAbort, { once: true });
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
    child.runs.delete(message.id);
    run.signal?.removeEventListener("abort", run.onAbort);
    if (message.type === "done") run.resolve(message.stdout);
    else if (message.aborted && run.signal)
      run.reject(Object.assign(abortError(run.signal), message.error.fields));
    else run.reject(errorOf(message.error));
  }

  /**
   * A run in flight fails and is never started again, since git may already
   * have acted. Its git outlived the process that could stop it, so it is
   * ended here.
   */
  private ended(child: Child): void {
    if (this.child === child) this.child = undefined;
    for (const run of child.runs.values()) {
      run.signal?.removeEventListener("abort", run.onAbort);
      if (run.pid !== undefined) {
        try {
          process.kill(run.ownGroup ? -run.pid : run.pid, "SIGTERM");
        } catch {
          // ESRCH: it has already ended.
        }
      }
      const error = run.signal?.aborted
        ? abortError(run.signal)
        : Object.assign(new Error(`Command failed: ${run.cmd}\nThe process running git ended.`), {
            code: null,
            killed: false,
            signal: null,
          });
      run.reject(Object.assign(error, { cmd: run.cmd, stdout: "", stderr: "" }));
    }
    child.runs.clear();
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
