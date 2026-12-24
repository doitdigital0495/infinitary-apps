import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve as resolvePath } from "node:path";
import type { Readable } from "node:stream";
import { getSystemErrorName } from "node:util";

export type GitRunOptions = {
  env: NodeJS.ProcessEnv;
  maxBuffer: number;
  timeoutMs?: number;
  /**
   * When the time limit ends, as `monotonicMs` counts: the one `timeoutMs` set
   * as the run was submitted, so no wait to be started adds to it.
   */
  deadline?: number;
  /** Whether git leads a process group of its own, which a stop ends whole. */
  ownGroup: boolean;
  cwd?: string;
  /**
   * The program that holds git back until `go` (scripts/git-gate.c), in a
   * process group of its own. Never set on Windows.
   */
  gate?: string;
};

/** Where the program would start from, or nothing where it would not start. */
function startable(file: string, path: string, cwd: string): string | undefined {
  const folders = file.includes("/") ? [""] : path.split(delimiter);
  return folders
    .map((folder) => resolvePath(cwd, folder, file))
    .find((candidate) => {
      try {
        accessSync(candidate, constants.X_OK);
        return statSync(candidate).isFile() && statSync(cwd).isDirectory();
      } catch {
        return false;
      }
    });
}

/**
 * `gate` where `file` can start behind it, or nothing where this build has no
 * gate, or the program would not start, which only its own start words as the
 * system does.
 */
export function gateFor(
  gate: string | undefined,
  file: string,
  path = "",
  cwd = process.cwd(),
): string | undefined {
  if (!gate || !startable(file, path, cwd)) return undefined;
  return startable(gate, path, cwd);
}

/**
 * The system's elapsed clock, which the app and the starter read alike and no
 * correction of the wall clock moves.
 */
export function monotonicMs(): number {
  return Number(process.hrtime.bigint() / 1_000_000n);
}

export function pastDeadline({ deadline }: Pick<GitRunOptions, "deadline">): boolean {
  return deadline !== undefined && monotonicMs() >= deadline;
}

/** The failure of a run whose limit passed before anything could start it. */
export function timedOut(cmd: string): Error {
  const fields = { cmd, stdout: "", stderr: "", code: null, killed: true, signal: "SIGTERM" };
  // Nothing ran, so nothing was sent anywhere.
  return Object.assign(new Error(`Command failed: ${cmd}\n`), fields, { unsent: true });
}

/**
 * The error a direct spawn gives for the `errno` the gate's own start of the
 * program met: Node words these five one way, every other as `spawn E...`.
 */
function launchError(errno: number, file: string, args: readonly string[]): Error {
  const code = getSystemErrorName(-errno);
  const named = ["EACCES", "EAGAIN", "EMFILE", "ENFILE", "ENOENT"].includes(code);
  // i18n-exempt: an error's field, as Node words it
  const syscall = named ? `spawn ${file}` : "spawn";
  const fields = { errno: -errno, code, syscall };
  return Object.assign(
    new Error(`${syscall} ${code}`),
    fields,
    named ? { path: file, spawnargs: [...args] } : {},
  );
}

/** Takes stdout as it arrives; git is read no further until `more` is called. */
export type GitSink = (chunk: Buffer, more: () => void) => void;

export type GitRun = {
  /** Unset when the program did not start. */
  pid: number | undefined;
  /** The whole of stdout, or the failure `runGitProcess` describes. */
  done: Promise<string>;
  /** Ends git; a run it stops fails with `why`, else as any ended command. */
  stop: (why?: Error) => void;
  /** Lets a gated run's program start. */
  go: () => void;
};

/** Runs git on the calling thread's own process (`gitProcess.ts` picks which). */
export function startGit(
  file: string,
  args: readonly string[],
  options: GitRunOptions,
  /** With one, stdout goes to it whole, however large, and `done` answers "". */
  sink?: GitSink,
): GitRun {
  const { maxBuffer, timeoutMs, ownGroup, cwd, gate } = options;
  const cmd = [file, ...args].join(" ");
  const group = ownGroup || gate !== undefined;
  const spawned = { env: options.env, cwd, windowsHide: true };
  // The gate says on a fourth pipe why it could not become the program.
  const child = gate
    ? spawn(gate, [file, ...args], {
        ...spawned,
        detached: true,
        stdio: ["pipe", "pipe", "pipe", "pipe"],
      })
    : spawn(file, args, { ...spawned, detached: ownGroup, stdio: "pipe" });
  let errno = "";
  (child.stdio[3] as Readable | undefined)?.on("data", (chunk: Buffer) => {
    errno += chunk.toString("utf8");
  });
  // A run that ended before its byte leaves the write nowhere to go.
  child.stdin.on("error", () => {});
  const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
  const bytes = { stdout: 0, stderr: 0 };
  let failure: Error | undefined;
  let killed = false;
  let settled = false;
  const stop = (why?: Error): void => {
    if (killed || settled) return;
    killed = true;
    failure ??= why;
    // Its helpers hold these pipes too, and a reader that left never drains
    // them: the run ends when git does, or now where git already has. Git's
    // group is signalled either way, since they may outlive it.
    child.stdout.destroy();
    child.stderr.destroy();
    try {
      if (group && child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  };
  let letGo = gate === undefined;
  const limit = (): void => stop(letGo ? undefined : timedOut(cmd));
  const go = (): void => {
    // Heard late, as by a process that was stuck: the limit's own timer may not have run yet.
    if (pastDeadline(options)) limit();
    else if (gate) {
      letGo = true;
      child.stdin.write("\n");
    }
  };
  const done = new Promise<string>((resolve, reject) => {
    const left = options.deadline === undefined ? timeoutMs : options.deadline - monotonicMs();
    const timer = timeoutMs ? setTimeout(limit, left) : undefined;
    const settle = (code: number | null, ended: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (errno) failure ??= launchError(Number(errno), file, args);
      const stdout = Buffer.concat(output.stdout).toString("utf8");
      const stderr = Buffer.concat(output.stderr).toString("utf8");
      if (!failure && !killed && code === 0 && ended === null) {
        resolve(stdout);
        return;
      }
      const error =
        failure ??
        Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), {
          code,
          killed,
          signal: ended,
        });
      reject(Object.assign(error, { cmd, stdout, stderr }));
    };
    if (sink) {
      child.stdout.on("data", (chunk: Buffer) => {
        child.stdout.pause();
        sink(chunk, () => child.stdout.resume());
      });
    }
    for (const stream of sink ? (["stderr"] as const) : (["stdout", "stderr"] as const)) {
      child[stream].on("data", (chunk: Buffer) => {
        const room = maxBuffer - bytes[stream];
        bytes[stream] += chunk.length;
        output[stream].push(chunk.length > room ? chunk.subarray(0, Math.max(room, 0)) : chunk);
        if (bytes[stream] > maxBuffer) {
          const overflow = new RangeError(`${stream} maxBuffer length exceeded`);
          failure ??= Object.assign(overflow, { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
          stop();
        }
      });
    }
    child.on("error", (caught) => {
      failure ??= caught;
      child.stdout.destroy();
      child.stderr.destroy();
      settle(null, null);
    });
    child.once("close", settle);
  });
  return { pid: child.pid, done, stop, go };
}
