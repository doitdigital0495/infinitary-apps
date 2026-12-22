import { spawn } from "node:child_process";

export type GitRunOptions = {
  env: NodeJS.ProcessEnv;
  maxBuffer: number;
  timeoutMs?: number;
  /** Whether git leads a process group of its own, which a stop ends whole. */
  ownGroup: boolean;
  cwd?: string;
};

/** Takes stdout as it arrives; git is read no further until `more` is called. */
export type GitSink = (chunk: Buffer, more: () => void) => void;

export type GitRun = {
  /** Unset when the program did not start. */
  pid: number | undefined;
  /** The whole of stdout, or the failure `runGitProcess` describes. */
  done: Promise<string>;
  /** Ends git; a run it stops fails with `why`, else as any ended command. */
  stop: (why?: Error) => void;
};

/** Runs git on the calling thread's own process (`gitProcess.ts` picks which). */
export function startGit(
  file: string,
  args: readonly string[],
  options: GitRunOptions,
  /** With one, stdout goes to it whole, however large, and `done` answers "". */
  sink?: GitSink,
): GitRun {
  const { maxBuffer, timeoutMs, ownGroup, cwd } = options;
  const cmd = [file, ...args].join(" ");
  const child = spawn(file, args, { env: options.env, cwd, detached: ownGroup });
  const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
  const bytes = { stdout: 0, stderr: 0 };
  let failure: Error | undefined;
  let killed = false;
  let settled = false;
  const stop = (why?: Error): void => {
    if (killed || child.exitCode !== null || child.signalCode !== null) return;
    killed = true;
    failure ??= why;
    // Its helpers hold these pipes too: the run ends when git does.
    child.stdout.destroy();
    child.stderr.destroy();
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
  return { pid: child.pid, done, stop };
}
