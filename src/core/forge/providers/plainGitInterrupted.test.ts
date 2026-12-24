import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { buildTestGitGate, bundleGitStarter } from "../../../../tests/helpers/gitStarterBundle";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { unread } from "../../batches/stackReplay";
import type { HostChildSpawner } from "../../host";
import { hostEnv } from "../../hostEnv";
import { forkChildProcess } from "../../sql/forkChildProcess";
import { git } from "../../workspace/git";
import { installGitStarter, runGitProcess } from "../../workspace/gitProcess";
import { PlainGitForge } from "./plainGit";

// The intent (INA-427): a git cut off with the process that started it says
// nothing about the project's host, so nobody is told to push again for it, and
// a push cut off may have arrived; one cut off before git was let go was not sent.

let cut: "every run" | "the push unasked" | "the push" | "nothing" = "every run";
/** The push's process id is heard only once its time limit has passed. */
let late = false;

beforeAll(async () => {
  const forked = forkChildProcess(await bundleGitStarter());
  // The starter ends as soon as it is asked for anything.
  const starting: HostChildSpawner = {
    spawn: () => {
      const child = forked.spawn();
      const pushes = new Set<number>();
      return {
        ...child,
        onMessage: (listener) =>
          child.onMessage((message) => {
            const { type, id } = message as { type: string; id: number };
            if (late && type === "started" && pushes.has(id)) {
              const nextDay = process.hrtime.bigint() + 24n * 60n * 60n * 1_000_000_000n;
              vi.spyOn(process.hrtime, "bigint").mockReturnValue(nextDay);
            }
            listener(message);
          }),
        postMessage: (message) => {
          const { type, id, args } = message as { type: string; id: number; args?: string[] };
          if (type === "run" && args?.includes("push")) pushes.add(id);
          // The starter ends where the push is asked for, or let go, or at once.
          const lost =
            cut === "every run" ||
            (pushes.has(id) &&
              ((cut === "the push unasked" && type === "run") ||
                (cut === "the push" && type === "go")));
          if (lost) process.kill(child.pid as number, "SIGKILL");
          else child.postMessage(message);
        },
      };
    },
  };
  installGitStarter(starting, buildTestGitGate());
}, 60_000);
afterAll(() => installGitStarter(undefined));

it("reads a lost starter as this computer's fault, never the project host's answer", async () => {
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

it("calls a push cut off uncertain, and one git never made unsent", async () => {
  cut = "nothing";
  const dir = scratchDir("inf-git-push-");
  const origin = scratchDir("inf-git-origin-");
  await git(origin, ["init", "--quiet", "--bare", "-b", "main"]);
  await git(dir, ["init", "--quiet", "-b", "work"]);
  await git(dir, [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-qm",
    "c",
    "--allow-empty",
  ]);
  await git(dir, ["remote", "add", "origin", origin]);
  await git(dir, ["push", "--quiet", "origin", "work", "work:main"]);
  const headSha = await git(dir, ["rev-parse", "HEAD"]);
  const forge = new PlainGitForge({ kind: "git", host: null, place: null, dir });
  const change = { branch: "work", headSha, url: null };

  cut = "the push";
  const uncertain = { name: "ForgeWriteError", outcome: "uncertain" };
  await expect(forge.openChange({ branch: "work" })).rejects.toMatchObject(uncertain);
  await expect(forge.putIn(change, headSha)).rejects.toMatchObject(uncertain);
  await expect(forge.close(change)).rejects.toMatchObject(uncertain);
  cut = "the push unasked";
  const unsent = { failure: "transient", beforeSend: true };
  await expect(forge.putIn(change, headSha)).rejects.toMatchObject(unsent);
  cut = "every run";
  await expect(forge.putIn(change, headSha)).rejects.toMatchObject({ beforeSend: true });
  cut = "nothing";
  late = true;
  await expect(forge.putIn(change, headSha)).rejects.toMatchObject(unsent);
  vi.restoreAllMocks();
});
