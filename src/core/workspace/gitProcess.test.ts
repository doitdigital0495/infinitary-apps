import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { buffer, text } from "node:stream/consumers";
import { serialize } from "node:v8";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { buildTestGitGate, bundleGitStarter } from "../../../tests/helpers/gitStarterBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { homeSourceOf } from "../devices/sourceArchive";
import type { HostChildSpawner } from "../host";
import { hostEnv } from "../hostEnv";
import { windowsJobs } from "../placed/windowsProcesses";
import * as platform from "../platform";
import { forkChildProcess } from "../sql/forkChildProcess";
import { git, writeGitBlob } from "./git";
import { installGitStarter, runGitProcess, STARTER_GRACE_MS, streamGitProcess } from "./gitProcess";
import { monotonicMs, startGit } from "./gitRun";

// The intent (INA-427): git starts from a process of its own, behaves as one
// started by the app did, and that process is started again if it ends.

let spawner: HostChildSpawner;
let starters: number[];
let gate: string;

beforeAll(async () => {
  gate = buildTestGitGate();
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
  installGitStarter(spawner, gate);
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

/** Prints the process that started git: the shell's parent is git, and `ps` names git's. */
const STARTED_BY = ["-c", "alias.parent=!ps -o ppid= -p $PPID", "parent"];

/** A project host that accepts and never answers, as `git.test.ts` stands in. */
async function silentHost() {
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
  /** Settles once whoever connected has ended, or dropped the connection. */
  const closed = connected.then(
    (connection) => new Promise<void>((resolve) => connection.once("close", () => resolve())),
  );
  return { url: `http://127.0.0.1:${port}/project.git`, connected, closed };
}

/**
 * A git that stays running with a helper of its own holding a connection to a
 * silent host. Only the helper's end closes the connection.
 */
async function hangingGit(options: Partial<Parameters<typeof runGitProcess>[2]>) {
  const { url, connected, closed } = await silentHost();
  const failure = failureOf(
    run(["ls-remote", "--", url, "HEAD"], {
      env: { ...hostEnv(), GIT_TERMINAL_PROMPT: "0" },
      ...options,
    }),
  );
  await connected;
  return { failure, closed };
}

/**
 * Arguments for a git that ends at once, leaving one of its own, with its
 * output, waiting on a silent host; `report` gets the ended git's id.
 */
async function leftBehind() {
  const { url, connected, closed } = await silentHost();
  const report = join(scratchDir("infinitary-git-left-"), "pid");
  const alias = `alias.left=!GIT_TERMINAL_PROMPT=0 git ls-remote -- ${url} HEAD & echo $PPID > '${report}'`;
  const ended = async () => {
    await connected;
    await vi.waitFor(() => {
      const pid = Number(readFileSync(report, "utf8"));
      expect(pid).toBeGreaterThan(0);
      expect(() => process.kill(pid, 0)).toThrow();
    });
  };
  return { args: ["-c", alias, "left"], ended, closed };
}

it("gives git the caller's environment and returns its output", async () => {
  const env = { ...hostEnv(), GIT_CONFIG_PARAMETERS: "'inf.probe=held'" };
  await expect(run(["config", "--get", "inf.probe"], { env })).resolves.toBe("held\n");
});

// The goal keeps git's environment through the helper. Windows' check of Git's
// version passes `process.env` itself, which Electron refuses to send.
it("sends the starter the app's own environment object, which Electron cannot copy", async () => {
  installGitStarter(
    {
      spawn: () => {
        const child = spawner.spawn();
        return {
          ...child,
          // Electron's utility process serializes a message as `serialize` does; a test's fork does not.
          postMessage: (message) => {
            serialize(message);
            child.postMessage(message);
          },
        };
      },
    },
    gate,
  );
  await expect(
    runGitProcess("git", ["--version"], { env: process.env, maxBuffer: 1024 * 1024 }),
  ).resolves.toMatch(/^git version /);
});

it("hands the program behind the gate the environment a direct start gives it", async () => {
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
  // No shell and no git in between, either of which rewrites some of these.
  const throughStarter = await run([], { env }, "/usr/bin/env");
  expect(starters).toHaveLength(1);
  installGitStarter(undefined);
  expect(throughStarter).toBe(await run([], { env }, "/usr/bin/env"));
});

// INA-427: the app's own program holds git back, whatever the PATH holds; a
// build without it leaves the start to the app.
it.skipIf(process.platform === "win32")(
  "starts git by the starter on a PATH holding git alone, and by the app with no gate",
  async () => {
    const path = scratchDir("infinitary-only-git-");
    symlinkSync(
      (await run(["-c", "alias.which=!command -v git", "which"])).trim(),
      join(path, "git"),
    );
    const parent = ["-c", "alias.parent=!/bin/ps -o ppid= -p $PPID", "parent"];
    const env = { ...hostEnv(), PATH: path };
    await expect(run(parent, { env }).then(Number)).resolves.toBe(starters[0]);
    const streamed = streamGitProcess("git", parent, { env });
    await expect(text(streamed.stream).then(Number)).resolves.toBe(starters[0]);
    installGitStarter(spawner, join(path, "no-gate"));
    await expect(run(parent, { env }).then(Number)).resolves.toBe(process.pid);
  },
);

/** Moves the elapsed clock this process reads `ms` past where it is. */
function elapse(ms: number): void {
  const later = process.hrtime.bigint() + BigInt(ms) * 1_000_000n;
  vi.spyOn(process.hrtime, "bigint").mockReturnValue(later);
}

/** A starter that answers a run, once told to, that nothing can hold it back. */
function ungating() {
  let answer: (message: unknown) => void = () => {};
  let asked = 0;
  installGitStarter({
    spawn: () => ({
      pid: undefined,
      postMessage: (message) => {
        const { type, id } = message as { type: string; id: number };
        if (type === "run") asked = id;
      },
      onMessage: (listener) => {
        answer = listener;
      },
      onExit: () => {},
      kill: () => {},
    }),
  });
  return { reply: () => answer({ type: "ungated", id: asked }) };
}

// INA-427: a run has one time limit, wherever it ends up starting.
it("spends on a start from the app only what the wait for the starter left of the limit", async () => {
  const marker = join(scratchDir("infinitary-git-late-"), "ran");
  const late = ungating();
  const expired = failureOf(
    run(["-c", `alias.mark=!touch '${marker}'`, "mark"], { timeoutMs: 60_000 }),
  );
  elapse(60_000);
  late.reply();
  await expect(expired).resolves.toMatchObject({ killed: true, signal: "SIGTERM", code: null });
  expect(existsSync(marker)).toBe(false);

  vi.restoreAllMocks();
  const slow = ungating();
  const shortened = failureOf(run(["-c", "alias.wait=!sleep 30", "wait"], { timeoutMs: 60_000 }));
  elapse(59_500);
  slow.reply();
  await expect(shortened).resolves.toMatchObject({ killed: true, signal: "SIGTERM" });
});

/** A starter whose word that a run is ready reaches the app only after `ms` of its clock. */
function lateReady(ms: number): HostChildSpawner {
  return {
    spawn: () => {
      const child = spawner.spawn();
      return {
        ...child,
        onMessage: (listener) =>
          child.onMessage((message) => {
            if ((message as { type: string }).type === "started") {
              elapse(ms);
              // A wall clock set back meanwhile gives the run no more time.
              vi.spyOn(Date, "now").mockReturnValue(Date.now() - 3_600_000);
            }
            listener(message);
          }),
      };
    },
  };
}

// INA-427: the time limit runs from submission, so readiness heard past it starts nothing.
it("starts no git for a run whose starter is ready only after the time limit", async () => {
  installGitStarter(lateReady(60_000), gate);
  const marker = join(scratchDir("infinitary-git-late-"), "ran");
  const failure = failureOf(
    run(["-c", `alias.mark=!touch '${marker}'`, "mark"], { timeoutMs: 60_000 }),
  );
  await expect(failure).resolves.toMatchObject({
    killed: true,
    signal: "SIGTERM",
    code: null,
    unsent: true,
  });
  vi.restoreAllMocks();
  // Answered by the same starter, after it has dealt with the run above.
  await run(["--version"]);
  expect(existsSync(marker)).toBe(false);
});

// INA-427: a starter that was stuck may read a run after its limit has passed.
it("starts nothing in the starter for a run it reads after the run's deadline", async () => {
  const child = spawner.spawn();
  const answer = new Promise((resolve) => child.onMessage(resolve));
  const marker = join(scratchDir("infinitary-git-stale-"), "ran");
  child.postMessage({
    type: "run",
    id: 1,
    file: "git",
    args: ["-c", `alias.mark=!touch '${marker}'`, "mark"],
    streamed: false,
    env: hostEnv(),
    maxBuffer: 1024,
    ownGroup: true,
    timeoutMs: 60_000,
    deadline: monotonicMs() - 1,
    gate,
  });
  await expect(answer).resolves.toMatchObject({
    type: "failed",
    error: { fields: { killed: true, signal: "SIGTERM", unsent: true } },
  });
  expect(existsSync(marker)).toBe(false);
  child.kill();
});

// INA-427: a push that never started must not read as one that may have arrived.
it.skipIf(process.platform === "win32").each([
  ["go is read past the limit", 60_000, true],
  ["the limit passes before any go", 50, false],
])("calls a held git unsent where %s", async (_, timeoutMs, go) => {
  const marker = join(scratchDir("infinitary-git-unsent-"), "ran");
  const held = startGit("git", ["-c", `alias.mark=!touch '${marker}'`, "mark"], {
    env: hostEnv(),
    maxBuffer: 1024,
    ownGroup: true,
    timeoutMs,
    deadline: monotonicMs() + timeoutMs,
    gate,
  });
  const failure = failureOf(held.done);
  if (go) {
    elapse(timeoutMs);
    held.go();
  }
  await expect(failure).resolves.toMatchObject({ killed: true, unsent: true });
  expect(existsSync(marker)).toBe(false);
});

// INA-427: a starter that goes silent once a run is refused is still replaced.
it("retires a starter that never answers the refusal of its late run", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const kills: number[] = [];
  let spawned = 0;
  installGitStarter({
    spawn: () => {
      spawned++;
      let answer: (message: unknown) => void = () => {};
      return {
        pid: undefined,
        postMessage: (message) => {
          const { type, id } = message as { type: string; id: number };
          if (type !== "run") return;
          queueMicrotask(() => {
            elapse(60_000);
            answer({ type: "started", id, pid: undefined });
          });
        },
        onMessage: (listener) => {
          answer = listener;
        },
        onExit: () => {},
        kill: () => kills.push(spawned),
      };
    },
  });
  await expect(failureOf(run(["--version"], { timeoutMs: 60_000 }))).resolves.toMatchObject({
    killed: true,
    unsent: true,
  });
  vi.advanceTimersByTime(STARTER_GRACE_MS);
  expect(kills).toEqual([1]);
  run(["--version"]).catch(() => {});
  expect(spawned).toBe(2);
});

// INA-427: the same error fields, whichever process meets the failed start.
it.skipIf(process.platform === "win32")(
  "words a start that fails behind the gate as a direct start does",
  async () => {
    // Executable to every check, and refused only by the system's own start of it.
    const broken = join(scratchDir("infinitary-git-broken-"), "git");
    writeFileSync(broken, "#!/infinitary-no-such-interpreter\n", { mode: 0o755 });
    const behindGate = await failureOf(run(["status"], {}, broken));
    expect(starters).toHaveLength(1);
    installGitStarter(undefined);
    expect(behindGate).toEqual(await failureOf(run(["status"], {}, broken)));
    expect(behindGate).toMatchObject({ code: "ENOENT", syscall: `spawn ${broken}` });
  },
);

// INA-427: a start the system refuses outright, as one with too many arguments.
it("fails the run where the start from the app throws", async () => {
  const starter = ungating();
  const failure = failureOf(run(["version", "x".repeat(2_000_000)]));
  starter.reply();
  await expect(failure).resolves.toMatchObject({ code: "E2BIG" });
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
    const unheard: HostChildSpawner = {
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
    };
    installGitStarter(unheard, gate);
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
    const beside = new AbortController();
    const other = await hangingGit({ signal: beside.signal });
    const left = await leftBehind();
    const streamed = streamGitProcess("git", left.args, { env: hostEnv() });
    await left.ended();
    const failure = streamed.done.catch((error: unknown) => error);
    streamed.stop();
    const stopped = await failure;
    expect(stopped).toMatchObject({ name: "AbortError" });
    expect(stopped).not.toHaveProperty("interrupted");
    // What git left is in its group, which the stop ends.
    await left.closed;
    beside.abort();
    await expect(other.failure).resolves.not.toHaveProperty("interrupted");
    expect(starters).toHaveLength(1);
  },
);

it.skipIf(process.platform === "win32")(
  "fails a run at its limit, its git long ended, and ends what git left holding its output",
  async () => {
    // Started from this process, whose clock the test drives.
    installGitStarter(undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const left = await leftBehind();
    const failure = failureOf(run(left.args, { timeoutMs: 600_000 }));
    await left.ended();
    vi.advanceTimersByTime(600_000);
    await expect(failure).resolves.toMatchObject({ killed: true, code: 0, signal: null });
    await left.closed;
  },
);

it("starts no git where the starter cannot be put in a job", async () => {
  vi.spyOn(platform, "hostPlatform").mockReturnValue("win32");
  vi.spyOn(windowsJobs, "lead").mockReturnValue(undefined);
  const sent: string[] = [];
  let answer: (message: unknown) => void = () => {};
  installGitStarter({
    spawn: () => ({
      pid: 2 ** 30,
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
