import { afterAll, beforeAll, expect, it } from "vitest";
import { bundleGitStarter } from "../../../../tests/helpers/gitStarterBundle";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { unread } from "../../batches/stackReplay";
import { hostEnv } from "../../hostEnv";
import { forkChildProcess } from "../../sql/forkChildProcess";
import { git } from "../../workspace/git";
import { installGitStarter, runGitProcess } from "../../workspace/gitProcess";
import { PlainGitForge } from "./plainGit";

// The intent (INA-427): a git cut off with the process that started it says
// nothing about the project's host, so nobody is told to push again for it, and
// a push cut off may have arrived.

let cut: "every run" | "the push" | "nothing" = "every run";

beforeAll(async () => {
  const forked = forkChildProcess(await bundleGitStarter());
  // The starter ends as soon as it is asked for anything.
  installGitStarter({
    spawn: () => {
      const child = forked.spawn();
      return {
        ...child,
        postMessage: (message) => {
          const { type, args } = message as { type: string; args?: string[] };
          // The push alone, or every run, ends the starter that was asked for it.
          if (
            cut === "every run" ||
            (cut === "the push" && type === "run" && args?.includes("push"))
          )
            process.kill(child.pid as number, "SIGKILL");
          else child.postMessage(message);
        },
      };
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

it("calls a push cut off uncertain, and a read before it unsent", async () => {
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
  cut = "every run";
  await expect(forge.putIn(change, headSha)).rejects.toMatchObject({ beforeSend: true });
});
