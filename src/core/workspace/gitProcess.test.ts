import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { buffer, text } from "node:stream/consumers";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { bundleGitStarter } from "../../../tests/helpers/gitStarterBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { homeSourceOf } from "../devices/sourceArchive";
import type { HostChildSpawner } from "../host";
import { hostEnv } from "../hostEnv";
import { windowsJobs } from "../placed/windowsProcesses";
import * as platform from "../platform";
import { forkChildProcess } from "../sql/forkChildProcess";
import { git, writeGitBlob } from "./git";
import { installGitStarter, runGitProcess, STARTER_GRACE_MS, streamGitProcess } from "./gitProcess";

// The intent (INA-427): git starts from a process of its own, behaves as one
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
const hosts: Server[] = [];
const connections: Socket[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const connection of connections.splice(0)) connection.destroy();
  await Promise.all(hosts.splice(0).map((host) => new Promise((done) => host.close(done))));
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

/** Ends a helper a failed case left running. */
function endIfLeft(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // ESRCH: the runner ended it.
  }
}

/** Prints the process that started git: the shell's parent is git, and `ps` names git's. */
const STARTED_BY = ["-c", "alias.parent=!ps -o ppid= -p $PPID", "parent"];

/**
 * A git that stays running with a helper of its own holding a connection: a
 * project host that accepts and never answers, as `git.test.ts` stands in.
 * Only the helper's end closes the connection.
 */
async function hangingGit(options: Partial<Parameters<typeof runGitProcess>[2]>) {
  let reached: (connection: Socket) => void = () => {};
  const connected = new Promise<Socket>((resolve) => {
    reached = resolve;
  });
  const host = createServer((connection) => {
    connection.resume();
    connections.push(connection);
    reached(connection);
  });
  hosts.push(host);
  await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
  const { port } = host.address() as { port: number };
  const failure = failureOf(
    run(["ls-remote", "--", `http://127.0.0.1:${port}/project.git`, "HEAD"], {
      env: { ...hostEnv(), GIT_TERMINAL_PROMPT: "0" },
      ...options,
    }),
  );
  const connection = await connected;
  const closed = new Promise<void>((resolve) => connection.once("close", () => resolve()));
  return { failure, closed };
}

it("gives git the caller's environment and returns its output", async () => {
  const env = { ...hostEnv(), GIT_CONFIG_PARAMETERS: "'inf.probe=held'" };
  await expect(run(["config", "--get", "inf.probe"], { env })).resolves.toBe("held\n");
});

it("hands git's gate nothing to rewrite: its environment matches a direct start's", async () => {
  // Names and values a shell drops or rewrites on its way to a program.
  const env = {
    ...hostEnv(),
    "inf.dotted": "kept",
    PWD: "/elsewhere",
    OLDPWD: "/gone",
    SHLVL: "3",
    IFS: "x",
    PERL5OPT: "-Mnosuch",
  };
  const shown = ["-c", "alias.shown=!cat /proc/$PPID/environ 2>/dev/null || env", "shown"];
  const throughStarter = await run(shown, { env });
  installGitStarter(undefined);
  expect(throughStarter).toBe(await run(shown, { env }));
});

it("starts every git from one process of its own, streamed ones included", async () => {
  const direct = await run(STARTED_BY);
  const repo = scratchDir("infinitary-git-blob-");
  await git(repo, ["init", "--quiet"]);
  // Far more than one chunk, so the blob crosses the port in many.
  const bytes = randomBytes(3 * 1024 * 1024);
  writeFileSync(join(repo, "big"), bytes);
  await git(repo, ["add", "big"]);
  await git(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "big"]);
  const commit = await git(repo, ["rev-parse", "HEAD"]);

  await writeGitBlob(repo, await git(repo, ["rev-parse", "HEAD:big"]), join(repo, "out"));
  expect(readFileSync(join(repo, "out")).equals(bytes)).toBe(true);
  const archive = homeSourceOf({ root: repo, commit }).archive();
  const packed = await buffer(archive.stream);
  await archive.ended;
  expect(gunzipSync(packed).includes(bytes)).toBe(true);
  const streamed = streamGitProcess("git", STARTED_BY, { env: hostEnv() });
  const parent = await text(streamed.stream);

  expect(starters).toHaveLength(1);
  expect(starters[0]).not.toBe(process.pid);
  expect(Number(direct)).toBe(starters[0]);
  expect(Number(parent)).toBe(starters[0]);
});

it("fails a blob it cannot read with git's words, and an archive with its exit code", async () => {
  const repo = scratchDir("infinitary-git-blob-");
  await git(repo, ["init", "--quiet"]);
  await expect(writeGitBlob(repo, "0".repeat(40), join(repo, "out"))).rejects.toMatchObject({
    message: `git cat-file blob ${"0".repeat(40)} failed`,
    stderr: expect.stringMatching(/fatal:/),
  });
  const archive = homeSourceOf({ root: repo, commit: "0".repeat(40) }).archive();
  archive.stream.resume();
  await expect(archive.ended).rejects.toThrow("Packing the source stopped (128).");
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
  // Nothing could hold it back, so the starter is never asked to.
  expect(starters).toHaveLength(0);
});

it("stops at the output limit, keeping that much", async () => {
  await expect(failureOf(run(["--version"], { maxBuffer: 3 }))).resolves.toMatchObject({
    name: "RangeError",
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    message: "stdout maxBuffer length exceeded",
    stdout: "git",
  });
});

it("ends git and what it started once the time limit passes", async () => {
  // Long enough for the helper to reach the host before the limit.
  const hung = await hangingGit({ timeoutMs: 4_000 });
  await expect(hung.failure).resolves.toMatchObject({ killed: true, signal: "SIGTERM" });
  await hung.closed;
});

it("ends git and what it started on an abort, failing with the abort's reason", async () => {
  const abort = new AbortController();
  const hung = await hangingGit({ signal: abort.signal });
  abort.abort("the task stopped");
  await expect(hung.failure).resolves.toMatchObject({
    name: "AbortError",
    code: "ABORT_ERR",
    cause: "the task stopped",
    stdout: "",
  });
  await hung.closed;
});

const INTERRUPTED = {
  code: null,
  signal: null,
  killed: false,
  interrupted: true,
  message: expect.stringContaining("The process running git ended."),
};

it.each<[string, Partial<Parameters<typeof runGitProcess>[2]>]>([
  ["a time limit", { timeoutMs: 60_000 }],
  ["no limit", {}],
])(
  "fails a run with %s whose starter ends, ends its git, and starts a new one for the next",
  async (_, options) => {
    const hung = await hangingGit(options);
    process.kill(starters[0] as number, "SIGKILL");
    await expect(hung.failure).resolves.toMatchObject(INTERRUPTED);
    await hung.closed;
    await expect(run(["--version"])).resolves.toMatch(/^git version /);
    expect(starters).toHaveLength(2);
    expect(starters[1]).not.toBe(starters[0]);
  },
);

// Windows holds a run back in the starter instead, which leaves no process to watch.
it.skipIf(process.platform === "win32")(
  "starts no git when the starter ends before the app has heard its process id",
  async () => {
    let heard: (pid: number) => void = () => {};
    const reported = new Promise<number>((resolve) => {
      heard = resolve;
    });
    installGitStarter({
      spawn: () => {
        const child = spawner.spawn();
        return {
          ...child,
          onMessage: (listener) =>
            child.onMessage((message) => {
              const { type, pid } = message as { type: string; pid: number };
              if (type === "started") heard(pid);
              else listener(message);
            }),
        };
      },
    });
    const ran = join(scratchDir("infinitary-git-held-"), "ran");
    const failure = failureOf(run(["-c", `alias.mark=!touch '${ran}'`, "mark"]));
    const pid = await reported;
    process.kill(starters[0] as number, "SIGKILL");
    await expect(failure).resolves.toMatchObject(INTERRUPTED);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
    expect(existsSync(ran)).toBe(false);
  },
);

// Git can end while its output is still open: unread by a reader that left, or held by a helper.
it.skipIf(process.platform === "win32")(
  "ends a stopped stream whose git has ended, leaving the starter to the other runs",
  async () => {
    const report = join(scratchDir("infinitary-git-stream-"), "pids");
    const args = ["-c", `alias.held=!sleep 60 & echo $PPID $! > '${report}'`, "held"];
    const beside = new AbortController();
    const other = await hangingGit({ signal: beside.signal });
    const streamed = streamGitProcess("git", args, { env: hostEnv() });
    const [git, helper] = await vi.waitFor(() => {
      const pids = readFileSync(report, "utf8").trim().split(" ").map(Number);
      expect(pids).toHaveLength(2);
      return pids as [number, number];
    });
    try {
      await vi.waitFor(() => expect(() => process.kill(git, 0)).toThrow());
      const failure = streamed.done.catch((error: unknown) => error);
      streamed.stop();
      const stopped = await failure;
      expect(stopped).toMatchObject({ name: "AbortError" });
      expect(stopped).not.toHaveProperty("interrupted");
      // The helper is in git's group, which the stop ends.
      await vi.waitFor(() => expect(() => process.kill(helper, 0)).toThrow());
      beside.abort();
      await expect(other.failure).resolves.not.toHaveProperty("interrupted");
      expect(starters).toHaveLength(1);
    } finally {
      endIfLeft(helper);
    }
  },
  30_000,
);

it.skipIf(process.platform === "win32")(
  "fails a run at its limit and ends what git left holding its output",
  async () => {
    const report = join(scratchDir("infinitary-git-left-"), "pid");
    const args = ["-c", `alias.left=!sleep 60 & echo $! > '${report}'`, "left"];
    // Long enough for git to have started the helper and ended before it.
    const failure = failureOf(run(args, { timeoutMs: 4_000 }));
    try {
      await expect(failure).resolves.toMatchObject({ killed: true, code: 0, signal: null });
      const helper = Number(readFileSync(report, "utf8"));
      await vi.waitFor(() => expect(() => process.kill(helper, 0)).toThrow());
    } finally {
      endIfLeft(Number(readFileSync(report, "utf8")));
    }
  },
  30_000,
);

it("starts no git where the starter cannot be put in a job", async () => {
  vi.spyOn(platform, "hostPlatform").mockReturnValue("win32");
  vi.spyOn(windowsJobs, "lead").mockReturnValue(undefined);
  const sent: string[] = [];
  let answer: (message: unknown) => void = () => {};
  installGitStarter({
    spawn: () => ({
      pid: 1,
      // A starter on Windows, which starts nothing until it is told to.
      postMessage: (message) => {
        const { type, id } = message as { type: string; id: number };
        sent.push(type);
        if (type === "run") queueMicrotask(() => answer({ type: "started", id, pid: undefined }));
      },
      onMessage: (listener) => {
        answer = listener;
      },
      onExit: () => {},
      kill: () => {},
    }),
  });
  await expect(failureOf(run(["--version"]))).resolves.toMatchObject({
    interrupted: true,
    message: expect.stringContaining("could not be put in a job"),
  });
  expect(sent).toEqual(["run", "abort"]);
});

it.each(["its time limit", "an abort"])(
  "kills a starter that stays silent past %s, so the run never outwaits it",
  async (stop) => {
    await run(["--version"]);
    process.kill(starters[0] as number, "SIGSTOP");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const abort = new AbortController();
    const limit = stop === "its time limit";
    const failure = failureOf(
      run(["--version"], limit ? { timeoutMs: 1_000 } : { signal: abort.signal }),
    );
    if (!limit) abort.abort();
    vi.advanceTimersByTime((limit ? 1_000 : 0) + STARTER_GRACE_MS);
    await expect(failure).resolves.toMatchObject(
      limit ? { killed: true, interrupted: true } : { name: "AbortError", interrupted: true },
    );
    vi.useRealTimers();
    await expect(run(["--version"])).resolves.toMatch(/^git version /);
    expect(starters).toHaveLength(2);
  },
);

it("fails a stuck run at its limit, without waiting for the starter to exit", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // A process that hears nothing and that no kill reaches.
  installGitStarter({
    spawn: () => ({
      pid: undefined,
      postMessage: () => {},
      onMessage: () => {},
      onExit: () => {},
      kill: () => {},
    }),
  });
  const failure = failureOf(run(["--version"], { timeoutMs: 1_000 }));
  vi.advanceTimersByTime(1_000 + STARTER_GRACE_MS);
  await expect(failure).resolves.toMatchObject({ killed: true, interrupted: true });
});
