import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve as resolvePath } from "node:path";
import { hostPlatform } from "../platform";

export type GitRunOptions = {
  env: NodeJS.ProcessEnv;
  maxBuffer: number;
  timeoutMs?: number;
  /** Whether git leads a process group of its own, which a stop ends whole. */
  ownGroup: boolean;
  cwd?: string;
  /**
   * What holds git back until `go` (`gateFor`), in a process group of its
   * own. Set by the starter, never on Windows.
   */
  gate?: string;
};

/**
 * Waits for a byte before becoming the program, keeping its process id and
 * group: with the sender gone the input ends and nothing runs, so no program
 * runs that the sender of that byte could not already end. perl, since it
 * hands its environment on as it got it, where a shell rewrites some of it
 * and `dash` drops the names it cannot read.
 */
// i18n-exempt: perl code, read by no person
const GATE = "sysread(STDIN, $_, 1) or exit 1; exec { $ARGV[0] } @ARGV; exit 127";
/** Taint mode ignores the environment's `PERL5OPT` and `PERL5LIB`; `-X` hides its warnings. */
const GATE_FLAGS = ["-t", "-X", "-e", GATE];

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
 * The gate to start `file` behind, or nothing where there is no perl, or the
 * program would not start, which only its own start words as the system does.
 */
export function gateFor(file: string, path = "", cwd = process.cwd()): string | undefined {
  if (!startable(file, path, cwd)) return undefined;
  // A Mac's own perl, which a PATH may leave out.
  const system = hostPlatform() === "darwin" ? startable("/usr/bin/perl", path, cwd) : undefined;
  return system ?? startable("perl", path, cwd);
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
  const child = gate
    ? spawn(gate, [...GATE_FLAGS, file, ...args], { ...spawned, detached: true })
    : spawn(file, args, { ...spawned, detached: ownGroup });
  // A run that ended before its byte leaves the write nowhere to go.
  child.stdin.on("error", () => {});
  const go = (): void => {
    if (gate) child.stdin.write("\n");
  };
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
  const done = new Promise<string>((resolve, reject) => {
    const timer = timeoutMs ? setTimeout(() => stop(), timeoutMs) : undefined;
    const settle = (code: number | null, ended: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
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
