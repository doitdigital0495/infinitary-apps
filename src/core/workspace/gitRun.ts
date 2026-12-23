import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, resolve as resolvePath } from "node:path";

export type GitRunOptions = {
  env: NodeJS.ProcessEnv;
  maxBuffer: number;
  timeoutMs?: number;
  /** Whether git leads a process group of its own, which a stop ends whole. */
  ownGroup: boolean;
  cwd?: string;
};

/**
 * Waits for a line before becoming the program, keeping its process id and
 * group: with the sender gone the input ends and nothing runs, so no program
 * runs that the sender of that line could not already end. bash, since `dash`
 * drops the environment variables whose names it cannot read.
 */
// i18n-exempt: shell code, read by no person
const GATE = 'read -r _ || exit 1; exec "$0" "$@"';
const gateShell = (): string => (existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh");

/** Whether the program would start, so one that would not still fails with the system's own error. */
function startable(file: string, path = "", cwd = process.cwd()): boolean {
  const folders = file.includes("/") ? [""] : path.split(delimiter);
  return folders.some((folder) => {
    const candidate = resolvePath(cwd, folder, file);
    try {
      accessSync(candidate, constants.X_OK);
      return statSync(candidate).isFile() && statSync(cwd).isDirectory();
    } catch {
      return false;
    }
  });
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
  /** Starts nothing until `go`, in a process group of its own. Not for Windows. */
  gated = false,
): GitRun {
  const { maxBuffer, timeoutMs, ownGroup, cwd } = options;
  const cmd = [file, ...args].join(" ");
  const held = gated && startable(file, options.env.PATH, cwd);
  const spawned = { env: options.env, cwd, windowsHide: true };
  const child = held
    ? spawn(gateShell(), ["-p", "-c", GATE, file, ...args], { ...spawned, detached: true })
    : spawn(file, args, { ...spawned, detached: ownGroup });
  // A run that ended before its line leaves the write nowhere to go.
  child.stdin.on("error", () => {});
  const go = (): void => {
    if (held) child.stdin.write("\n");
  };
  const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
  const bytes = { stdout: 0, stderr: 0 };
  let failure: Error | undefined;
  let killed = false;
  let settled = false;
  const stop = (why?: Error): void => {
    if (killed || settled) return;
    failure ??= why;
    // Its helpers hold these pipes too, and a reader that left never drains
    // them: the run ends when git does, or now where git already has.
    child.stdout.destroy();
    child.stderr.destroy();
    if (child.exitCode !== null || child.signalCode !== null) return;
    killed = true;
    try {
      if (ownGroup && child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  };
  const done = new Promise<string>((resolve, reject) => {
    const timer = timeoutMs ? setTimeout(() => stop(), timeoutMs) : undefined;
    const settle = (code: number | null, ended: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const stdout = Buffer.concat(output.stdout).toString("utf8");
      const stderr = Buffer.concat(output.stderr).toString("utf8");
      if (!failure && code === 0 && ended === null) {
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
