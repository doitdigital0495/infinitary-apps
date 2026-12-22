import { afterAll, beforeAll, expect, it } from "vitest";
import { bundleGitStarter } from "../../../../tests/helpers/gitStarterBundle";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { unread } from "../../batches/stackReplay";
import { hostEnv } from "../../hostEnv";
import { forkChildProcess } from "../../sql/forkChildProcess";
import { installGitStarter, runGitProcess } from "../../workspace/gitProcess";
import { PlainGitForge } from "./plainGit";

// The intent (INA-427): a git cut off with the process that started it says
// nothing about the project's host, so nobody is told to push again for it.

beforeAll(async () => {
  const forked = forkChildProcess(await bundleGitStarter());
  // The starter ends as soon as it is asked for anything.
  installGitStarter({
    spawn: () => {
      const child = forked.spawn();
      return { ...child, postMessage: () => process.kill(child.pid as number, "SIGKILL") };
    },
  });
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
