import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { buffer, text } from "node:stream/consumers";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { bundleGitStarter } from "../../../tests/helpers/gitStarterBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { unread } from "../batches/stackReplay";
import { homeSourceOf } from "../devices/sourceArchive";
import { PlainGitForge } from "../forge/providers/plainGit";
import type { HostChildSpawner } from "../host";
import { hostEnv } from "../hostEnv";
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

it("fails a run whose starter ends, ends its git, and starts a new one for the next", async () => {
  const hung = await hangingGit({ timeoutMs: 60_000 });
  process.kill(starters[0] as number, "SIGKILL");
  await expect(hung.failure).resolves.toMatchObject(INTERRUPTED);
  await hung.closed;
  await expect(run(["--version"])).resolves.toMatch(/^git version /);
  expect(starters).toHaveLength(2);
  expect(starters[1]).not.toBe(starters[0]);
});

// A Mac shows no environment of its own programs, Apple's git among them (`gitOrphans.ts`).
const namesEveryProcess = process.platform === "linux";

it.runIf(namesEveryProcess)(
  "ends what git started when the starter ends before its process id is heard",
  async () => {
    // The starter dies between starting git and its report arriving.
    installGitStarter({
      spawn: () => {
        const child = spawner.spawn();
        return {
          ...child,
          onMessage: (listener) =>
            child.onMessage((message) => {
              if ((message as { type: string }).type !== "started") listener(message);
            }),
        };
      },
    });
    // No limit and no signal: git has no process group to end it by.
    const hung = await hangingGit({});
    process.kill(starters[0] as number, "SIGKILL");
    await expect(hung.failure).resolves.toMatchObject(INTERRUPTED);
    await hung.closed;
  },
);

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

it("reads a lost starter as this computer's fault, never the project host's answer", async () => {
  // The starter ends as soon as it is asked for anything.
  installGitStarter({
    spawn: () => {
      const child = spawner.spawn();
      return {
        ...child,
        postMessage: () => process.kill(child.pid as number, "SIGKILL"),
      };
    },
  });
  const location = { kind: "git" as const, host: null, place: null, dir: scratchDir("inf-git-") };
  const transient = { failure: "transient" };
  await expect(new PlainGitForge(location).changeFor("work")).rejects.toMatchObject(transient);
  // Checking where a push goes reads git first: unanswered is not "wrong address".
  await expect(
    new PlainGitForge(location, "https://example.invalid/p.git").openChange({ branch: "work" }),
  ).rejects.toMatchObject(transient);
  const lost = await runGitProcess("git", ["--version"], {
    env: hostEnv(),
    maxBuffer: 1024,
  }).catch((error: unknown) => error);
  expect(() => unread(lost)).toThrow("The process running git ended.");
});
