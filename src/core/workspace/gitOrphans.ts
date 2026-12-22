import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { hostPlatform } from "../platform";

/**
 * Names the run a git belongs to in its environment, which everything it
 * starts inherits: the app knows its processes by it from before the first
 * of them exists, whether or not the starter lived to report a process id.
 */
export const GIT_RUN_ENV = "INFINITARY_GIT_RUN";

/**
 * Ends every process still carrying one of `runs`. Windows shows no other
 * process's environment, and a Mac none of the system's own programs'.
 */
export async function endGitRuns(runs: ReadonlySet<string>): Promise<void> {
  const platform = hostPlatform();
  if (platform === "win32" || runs.size === 0) return;
  for (const [pid, run] of platform === "linux" ? fromProc() : await fromPs()) {
    if (!runs.has(run)) continue;
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // ESRCH: it has already ended.
    }
  }
}

function* fromProc(): Iterable<[number, string]> {
  const prefix = `${GIT_RUN_ENV}=`;
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    let environ: string;
    try {
      environ = readFileSync(`/proc/${name}/environ`, "utf8");
    } catch {
      continue; // Another user's, or ended since the listing.
    }
    const entry = environ.split("\0").find((line) => line.startsWith(prefix));
    if (entry) yield [Number(name), entry.slice(prefix.length)];
  }
}

/** `ps -E` writes each process's environment after its command. */
async function fromPs(): Promise<[number, string][]> {
  const { stdout } = await promisify(execFile)("/bin/ps", ["-Eww", "-A", "-o", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const mark = new RegExp(` ${GIT_RUN_ENV}=(\\S+)`);
  return stdout.split("\n").flatMap((line): [number, string][] => {
    const run = mark.exec(line)?.[1];
    return run ? [[Number.parseInt(line, 10), run]] : [];
  });
}
