import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { waitCap } from "../../../tests/helpers/budgets";
import { bundleGitStarter } from "../../../tests/helpers/gitStarterBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HostChildSpawner } from "../host";
import { hostEnv } from "../hostEnv";
import { forkChildProcess } from "../sql/forkChildProcess";
import { installGitStarter, runGitProcess } from "./gitProcess";

// The intent (INA-427): a git started from its own process behaves as one
// started by the app did, and that process is started again if it ends.

let spawner: HostChildSpawner;
let starters: number[];

beforeAll(async () => {
  const forked = forkChildProcess(await bundleGitStarter());
  spawner = {
    spawn: () => {
      const child = forked.spawn();
      starters.push(child.pid ?? 0);
      return child;
    },
  };
}, 60_000);
beforeEach(() => {
  starters = [];
  installGitStarter(spawner);
});
afterAll(() => installGitStarter(undefined));

const run = (
  args: string[],
  options: Partial<Parameters<typeof runGitProcess>[2]> = {},
  file = "git",
) => runGitProcess(file, args, { env: hostEnv(), maxBuffer: 1024 * 1024, ...options });

const failureOf = (running: Promise<string>): Promise<Record<string, unknown>> =>
  running.then(
    (stdout) => {
      throw new Error(`git succeeded: ${stdout}`);
    },
    (error: Error) => ({ ...error, name: error.name, message: error.message, cause: error.cause }),
  );

/** A git that stays running, its own child writing that child's process id to `file`. */
function hangingGit(options: Partial<Parameters<typeof runGitProcess>[2]>) {
  const file = join(scratchDir("infinitary-git-hang-"), "pid");
  const running = run(["-c", `alias.hang=!echo $$ > '${file}'; exec sleep 60`, "hang"], options);
  const failure = failureOf(running);
  const child = async () => {
    await expect
      .poll(() => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"), {
        timeout: waitCap(10_000),
      })
      .toBe(true);
    return Number(readFileSync(file, "utf8"));
  };
  return { failure, child };
}

/** Running, not ended: an ended process nothing has reaped yet is a zombie. */
function alive(pid: number): boolean {
  try {
    return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

it("gives git the caller's environment and returns its output, from one process for every start", async () => {
  const env = { ...hostEnv(), GIT_CONFIG_PARAMETERS: "'inf.probe=held'" };
  await expect(run(["config", "--get", "inf.probe"], { env })).resolves.toBe("held\n");
  await expect(run(["config", "--get", "inf.probe"], { env })).resolves.toBe("held\n");
  expect(starters).toHaveLength(1);
  expect(starters[0]).not.toBe(process.pid);
});

it("fails with the exit code, output and command of a failed git", async () => {
  await expect(failureOf(run(["no-such-command"]))).resolves.toMatchObject({
    name: "Error",
    code: 1,
    killed: false,
    signal: null,
    cmd: "git no-such-command",
    stdout: "",
    stderr: expect.stringContaining("is not a git command"),
    message: expect.stringMatching(/^Command failed: git no-such-command\n/),
  });
});

it("fails with the system's error for a program that does not start", async () => {
  await expect(failureOf(run(["status"], {}, "infinitary-no-git"))).resolves.toMatchObject({
    code: "ENOENT",
    syscall: "spawn infinitary-no-git",
    cmd: "infinitary-no-git status",
    stdout: "",
    stderr: "",
  });
});

it("stops at the output limit, keeping that much", async () => {
  await expect(failureOf(run(["--version"], { maxBuffer: 3 }))).resolves.toMatchObject({
    name: "RangeError",
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    message: "stdout maxBuffer length exceeded",
    stdout: "git",
  });
});

it("ends git and what it started once the time limit passes", { timeout: 20_000 }, async () => {
  // Long enough for the child to be started and named before the limit.
  const hung = hangingGit({ timeoutMs: 4_000 });
  const child = await hung.child();
  await expect(hung.failure).resolves.toMatchObject({ killed: true, signal: "SIGTERM" });
  await expect.poll(() => alive(child)).toBe(false);
});

it("ends git and what it started on an abort, failing with the abort's reason", async () => {
  const abort = new AbortController();
  const hung = hangingGit({ signal: abort.signal });
  const child = await hung.child();
  abort.abort("the task stopped");
  await expect(hung.failure).resolves.toMatchObject({
    name: "AbortError",
    code: "ABORT_ERR",
    cause: "the task stopped",
    stdout: "",
  });
  await expect.poll(() => alive(child)).toBe(false);
});

it("fails a run whose starter ends, ends its git, and starts a new one for the next", async () => {
  const hung = hangingGit({ timeoutMs: 60_000 });
  const child = await hung.child();
  process.kill(starters[0] as number, "SIGKILL");
  await expect(hung.failure).resolves.toMatchObject({
    code: null,
    signal: null,
    killed: false,
    message: expect.stringContaining("The process running git ended."),
  });
  await expect.poll(() => alive(child)).toBe(false);
  await expect(run(["--version"])).resolves.toMatch(/^git version /);
  expect(starters).toHaveLength(2);
  expect(starters[1]).not.toBe(starters[0]);
});
