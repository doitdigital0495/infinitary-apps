import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangePresentationDraft } from "@shared/changePresentation";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { RISK_DIMENSIONS, type RiskDeclaration } from "@shared/risk";
import { describe, expect, it, vi } from "vitest";
import {
  adoptHere,
  api,
  commit,
  computerAccount,
  gate,
  gitProject,
  MODEL,
  model,
  PROVIDER,
  placedWorldHooks,
  type Step,
  said,
  world,
} from "../../../tests/helpers/placedWorld";
import { CONTRACT_CHANGES, changesWithout } from "../connection/contractChanges";
import { BATCH_OPEN_WORDS } from "../orchestrator/changePublication";
import { git, inheritWorktreeRemotes, taskRemoteName } from "../workspace/git";
import { checkedOutRefFor } from "../workspace/workspaceService";

// Intent: INF-11899's approved part I, an app change: "When a builder rebuilds a task on a
// new branch, make that branch the task's change", with "the old tip stays a named reference
// and is never deleted". INF-10458, the case it comes from, ran on a computer that runs work,
// and its review found the move left the repository's own record of the task's branch - the
// mark and the task's remote - on the old branch there, so the computer kept sending the old
// branch home. Here both sides are real: the home, the computer, and git on each.

// Integration budget (docs/test-cohorts.md, "Budgets"): real git on both sides, as
// placedWorkingCopies.test.ts, whose budget this takes.
vi.setConfig({ testTimeout: 25_000 });

// As placedWorkingCopies.test.ts: git here runs at this run's own priority, since this file
// is about a placed task's branch, not the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: () => Date.now(), reset: () => {} });

/** The publication's story, describing the rebuilt branch's one committed file. */
function rebuiltStory(base: string, head: string): ChangePresentationDraft {
  return {
    title: "feat: a blue footer",
    publishable: true,
    base,
    head,
    why: ["The website needs the requested footer."],
    whatChanged: ["Added the blue footer file."],
    before: ["The project contained its README alone."],
    after: ["The committed project includes the footer file."],
    views: [],
    noPicture: "This fixture checks unserved branch content, not a running website.",
    checked: [{ check: "Commit", result: "Git recorded the footer on the rebuilt branch." }],
    verification: ["Committed footer.html on the rebuilt branch."],
    risk: Object.fromEntries(
      RISK_DIMENSIONS.map((dimension) => [
        dimension,
        { level: "low", why: "Disposable footer content only." },
      ]),
    ) as RiskDeclaration,
    requiredActions: [],
    unfinished: [],
  };
}

const REBUILT = "inf/footer-rebuilt";

describe("a placed task whose builder rebuilt its work on a new branch", () => {
  it("moves the computer's mark of the task's branch with it each time, brings the new branch home and keeps the old one there", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    await at.start("t-rb", "Make the footer blue.", repo.id);

    const work = at.folders("t-rb").work;
    const clone = await git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const old = await git(work, ["branch", "--show-current"]);
    let oldTip: string;
    try {
      writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
      oldTip = await commit(work, "feat: a red footer");
    } finally {
      // Commit during Turn 1 so Turn 1's turn-end bringBranchHome lands oldTip, not project.main.
      turn1.open();
    }
    await expect.poll(() => home.tasks.get("t-rb")?.activity).toBe("idle");
    await expect.poll(() => home.tasks.get("t-rb")?.shape?.home_copy?.sha).toBe(oldTip);
    await git(work, ["switch", "--quiet", "-c", REBUILT, project.main]);
    writeFileSync(join(work, "footer.html"), "<footer>blue</footer>\n");
    const tip = await commit(work, "feat: a blue footer");

    // A declaration is one turn of the builder's, the working copy as it left it.
    const declared = async (branch: string) => {
      model([
        {
          tools: [
            {
              name: "check_change",
              args: { rebuild: { branch, evidence: "Rebuilt the footer." } },
            },
          ],
        },
        { text: "Declared." },
      ]);
      const before = api.requests.length;
      await home.supervisor.steer.steerCrewmate("t-rb", `Declare the rebuild on ${branch}.`);
      await expect.poll(() => api.requests.length - before).toBe(2);
      await expect.poll(() => home.tasks.get("t-rb")?.activity).toBe("idle");
      return said(api.requests[before + 1]);
    };
    // The same move asked twice reaches the computer twice: the work went back to the old
    // branch between them, so an answer kept from the first would leave the mark there.
    expect(await declared(REBUILT)).toContain(
      `Moved this task's change from ${old} to ${REBUILT}.`,
    );
    await git(work, ["switch", "--quiet", old]);
    expect(await declared(old)).toContain(`Moved this task's change from ${REBUILT} to ${old}.`);
    expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe("t-rb");
    await git(work, ["switch", "--quiet", REBUILT]);

    const steps: Step[] = [
      {
        tools: [
          {
            name: "check_change",
            args: { rebuild: { branch: REBUILT, evidence: "Rebuilt the footer on main." } },
          },
        ],
      },
      { tools: [{ name: "prepare_change", args: { story: rebuiltStory(project.main, tip) } }] },
      { tools: [{ name: "open_change", args: { title: "feat: a blue footer", presentation: 1 } }] },
      { text: "Moved and opened." },
    ];
    model(steps);
    const asked = api.requests.length;
    await home.supervisor.steer.steerCrewmate("t-rb", "Declare the rebuild and open the change.");
    await expect.poll(() => api.requests.length - asked).toBe(steps.length);
    await expect.poll(() => home.tasks.get("t-rb")?.activity).toBe("idle");

    expect(said(api.requests[asked + 1])).toContain(
      `Moved this task's change from ${old} to ${REBUILT}.`,
    );
    expect(home.tasks.get("t-rb")?.branch).toBe(REBUILT);
    // The computer's own record of the task's branch moved with the task's: what its
    // bundles home, moves, remade copies and close read as the task's branch.
    expect(await git(clone, ["config", "--get", `branch.${REBUILT}.infinitaryTask`])).toBe("t-rb");
    await expect(git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).rejects.toThrow();
    expect(said(api.requests[asked + 3])).toContain(`Opened the pushed branch ${REBUILT}`);
    // The rebuilt branch, not the old one, came home and went up under its own name.
    expect(await git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
    expect(await git(project.origin, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);

    // Closing the task removes its branch there, the rebuilt one; the old one stays, unmarked.
    await home.supervisor.sessions.interruptCrewmate("t-rb", "cancel");
    await expect.poll(() => home.tasks.get("t-rb")?.workspaceState).toBe("removed");
    await expect.poll(() => git(clone, ["branch", "--list", REBUILT])).toBe("");
    expect(await git(clone, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
  });

  it("in a project that merges in batches, confirms its story on the rebuilt branch, brings it home and keeps it the task's when the task moves to this Mac", async () => {
    // INF-10458's own setup: a GitHub project whose approved changes merge in batches,
    // its task on a computer that runs work. Git reaches the GitHub address at the test's
    // own bare repository, through git's environment config, on both sides.
    const project = await gitProject();
    const address = "https://github.com/octo/website.git";
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", `url.${project.origin}.insteadOf`);
    vi.stubEnv("GIT_CONFIG_VALUE_0", address);
    await git(project.home, ["remote", "set-url", "origin", address]);
    const destination = async () => ({
      host: "github.com",
      projectId: 1,
      fullName: "octo/website",
      visibility: "private" as const,
    });
    const at = await world(
      () =>
        Object.assign(project.forge(Buffer.alloc(0)), {
          kind: "github" as const,
          host: "github.com",
          changeFor: async () => null,
          branchHead: (branch: string) =>
            git(project.origin, ["rev-parse", `refs/heads/${branch}`]),
          storyDestination: destination,
          attachments: {
            destination,
            upload: async () => {
              throw new Error("A story with no pictures uploads nothing.");
            },
          },
        }),
      {
        runsHere: true,
        signedInTo: [],
        forges: () => ({
          hosts: [{ host: "github.com", name: "GitHub" }],
          signIns: [{ host: "github.com", name: "GitHub", login: "octo", state: "ok", since: 1 }],
        }),
      },
    );
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "queue-pr" });
    expect(home.repos.get(repo.id)?.host?.kind).toBe("github");
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    // The computer's own GitHub sign-in, as the home reads it before a GitHub task starts there.
    await home.signIns.refresh(at.deviceId);
    await at.start("t-rbb", "Make the footer blue.", repo.id);

    const work = at.folders("t-rbb").work;
    const old = await git(work, ["branch", "--show-current"]);
    let oldTip: string;
    try {
      writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
      oldTip = await commit(work, "feat: a red footer");
      await git(work, ["push", "--quiet", "origin", `HEAD:refs/heads/${old}`]);
    } finally {
      // Commit during Turn 1 and await its turn-end bringBranchHome before rebuilding so the
      // background bring cannot race ahead of the commit and write project.main to refs/heads/<old>.
      turn1.open();
    }
    await expect.poll(() => home.tasks.get("t-rbb")?.activity).toBe("idle");
    await expect.poll(() => home.tasks.get("t-rbb")?.shape?.home_copy?.sha).toBe(oldTip);
    await git(work, ["switch", "--quiet", "-c", REBUILT, project.main]);
    writeFileSync(join(work, "footer.html"), "<footer>blue</footer>\n");
    const tip = await commit(work, "feat: a blue footer");
    await git(work, ["push", "--quiet", "origin", `HEAD:refs/heads/${REBUILT}`]);

    const steps: Step[] = [
      {
        tools: [
          {
            name: "check_change",
            args: { rebuild: { branch: REBUILT, evidence: "Rebuilt the footer on main." } },
          },
        ],
      },
      { tools: [{ name: "prepare_change", args: { story: rebuiltStory(project.main, tip) } }] },
      { tools: [{ name: "open_change", args: { title: "feat: a blue footer", presentation: 1 } }] },
      { text: "Moved and confirmed." },
    ];
    model(steps);
    const asked = api.requests.length;
    await home.supervisor.steer.steerCrewmate(
      "t-rbb",
      "Declare the rebuild and confirm the story.",
    );
    await expect.poll(() => api.requests.length - asked).toBe(steps.length);
    await expect.poll(() => home.tasks.get("t-rbb")?.activity).toBe("idle");

    expect(said(api.requests[asked + 1])).toContain(
      `Moved this task's change from ${old} to ${REBUILT}.`,
    );
    expect(said(api.requests[asked + 3])).toContain(BATCH_OPEN_WORDS.confirmed(REBUILT));
    expect(home.tasks.get("t-rbb")?.branch).toBe(REBUILT);
    expect(home.tasks.changeFor("t-rbb")?.head.branch).toBe(REBUILT);
    expect(home.tasks.get("t-rbb")?.delivery?.headSha).toBe(tip);
    // The turn's end brought the rebuilt branch home under its own name, and the old one
    // home holds is its own tip, not the rebuild.
    await expect.poll(() => git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
    await expect.poll(() => home.tasks.get("t-rbb")?.shape?.home_copy?.sha).toBe(tip);
    expect(
      await git(project.home, ["for-each-ref", "--format=%(objectname)", `refs/heads/${old}`]),
    ).toBe(oldTip);

    // The task moves to this Mac: its copy here has the rebuilt branch checked out at its
    // tip, the task's branch stays the rebuilt one, and the old branch is not deleted.
    expect(
      await home.supervisor.moves.requestComputerMove("t-rbb", RUNS_ON_THIS_MAC, "captain"),
    ).toMatchObject({ ok: true });
    await expect
      .poll(() => home.tasks.get("t-rbb")?.shape?.computer_move, { timeout: 15_000 })
      .toBeUndefined();
    expect(home.tasks.get("t-rbb")?.deviceId ?? null).toBeNull();
    expect(home.tasks.get("t-rbb")?.branch).toBe(REBUILT);
    const here = home.tasks.get("t-rbb")?.worktreeDir ?? "";
    expect(await git(here, ["branch", "--show-current"])).toBe(REBUILT);
    expect(await git(here, ["rev-parse", "HEAD"])).toBe(tip);
    expect(await git(project.home, ["config", "--get", `branch.${REBUILT}.infinitaryTask`])).toBe(
      "t-rbb",
    );
    await expect(
      git(project.home, ["config", "--get", `branch.${old}.infinitaryTask`]),
    ).rejects.toThrow();
    expect(await git(project.origin, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
  });

  // Intent: INA-64 (captain choice: simplify), an app bug fix: rebuildBranchThere holds the
  // task's copy queue across the entire declaration so an in-flight bringBranchHome finishes
  // before adopt-branch starts, a bringBranchHome arriving mid-declaration waits until
  // moveOwnBranch commits, and moveOwnBranch clears home_copy and branch_rebuild atomically.
  it("holds the task's copy queue across the full rebuild declaration and clears the old home copy and pending rebuild atomically", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    await at.start("t-serial", "Make the footer blue.", repo.id);
    const work = at.folders("t-serial").work;
    const old = await git(work, ["branch", "--show-current"]);
    let oldTip: string;
    try {
      writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
      oldTip = await commit(work, "feat: a red footer");
    } finally {
      turn1.open();
    }
    await expect.poll(() => home.tasks.get("t-serial")?.activity).toBe("idle");
    await expect.poll(() => home.tasks.get("t-serial")?.shape?.home_copy?.sha).toBe(oldTip);

    // Switch to REBUILT at project.main (already held on home) so an unserialized adopt would
    // let the held bring overwrite refs/heads/<old> with project.main.
    await git(work, ["switch", "--quiet", "-c", REBUILT, project.main]);

    const bundleEntered = gate();
    const bundleRelease = gate();
    const adoptAfter = gate();
    const adoptRelease = gate();
    const rebuildCalled = gate();
    const afterDeclare = gate();
    const events: string[] = [];
    let heldBundle = false;
    let adoptOrderStarted = false;
    let secondBringStarted = false;
    const realAsk = home.devices.ask.bind(home.devices);
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:bundle") {
        if (!heldBundle) {
          heldBundle = true;
          bundleEntered.open();
          await bundleRelease.held;
          const result = await realAsk(...args);
          events.push("bundle1-done");
          return result;
        }
        secondBringStarted = true;
        events.push("bundle2-start");
      }
      if (args[1] === "inf:working-copy:adopt-branch") {
        adoptOrderStarted = true;
        events.push("adopt-start");
        const result = await realAsk(...args);
        // Hold right after worker adopt confirms and before moveOwnBranch commits.
        adoptAfter.open();
        await adoptRelease.held;
        return result;
      }
      return realAsk(...args);
    });
    const realRebuild = home.placed.copies.rebuildBranchThere.bind(home.placed.copies);
    const rebuildSpy = vi
      .spyOn(home.placed.copies, "rebuildBranchThere")
      .mockImplementation((taskId, deviceId, from, to, commitFn) => {
        rebuildCalled.open();
        return realRebuild(taskId, deviceId, from, to, () => {
          events.push("commit-move");
          return commitFn();
        });
      });
    try {
      const bringing1 = home.placed.bringBranchHome("t-serial", true);
      await bundleEntered.held;

      const steps: Step[] = [
        {
          tools: [
            {
              name: "check_change",
              args: { rebuild: { branch: REBUILT, evidence: "Rebuilt on main." } },
            },
          ],
        },
        { held: afterDeclare.held, text: "Declared." },
      ];
      model(steps);
      const asked = api.requests.length;
      await home.supervisor.steer.steerCrewmate("t-serial", "Declare the rebuild.");
      await rebuildCalled.held;
      // Round-trip over the same connection to prove rebuildBranchThere waits on the copy queue.
      expect((await home.placed.checkedOut("t-serial"))?.branch).toBe(REBUILT);
      expect(adoptOrderStarted).toBe(false);

      bundleRelease.open();
      await expect(bringing1).resolves.toBe(project.home);
      await adoptAfter.held;

      // branch_rebuild is durably persisted while the declaration is in flight, and a concurrent
      // bringBranchHome waits until moveOwnBranch commits instead of interleaving.
      expect(home.tasks.get("t-serial")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: REBUILT,
        fromHead: oldTip,
      });
      const bringing2 = home.placed.bringBranchHome("t-serial", true);
      expect((await home.placed.checkedOut("t-serial"))?.branch).toBe(REBUILT);
      expect(secondBringStarted).toBe(false);

      adoptRelease.open();
      await expect(bringing2).resolves.toBe(project.home);
      await expect.poll(() => api.requests.length - asked).toBe(steps.length);

      expect(events).toEqual(["bundle1-done", "adopt-start", "commit-move", "bundle2-start"]);
      expect(home.tasks.get("t-serial")?.branch).toBe(REBUILT);
      expect(home.tasks.get("t-serial")?.shape?.branch_rebuild).toBeUndefined();
      expect(home.tasks.get("t-serial")?.shape?.home_copy?.sha).toBe(project.main);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(await git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(project.main);

      afterDeclare.open();
      await expect.poll(() => home.tasks.get("t-serial")?.activity).toBe("idle");
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
    } finally {
      bundleRelease.open();
      adoptRelease.open();
      afterDeclare.open();
      rebuildSpy.mockRestore();
      askSpy.mockRestore();
    }
  });

  // Intent: INA-191 review finding (ordinary-copy-uses-unmarked-ref) and simplified design:
  // ordinary copies always follow the worker's task mark (omitting branch on
  // inf:working-copy:bundle and making zero status RPCs or timeline reads) so a renamed branch
  // whose former name is reused for an unmarked branch at main never overwrites refs/heads/<own>
  // or shape.home_copy, while explicit other-branch copies still pin their named branch.
  it("keeps mark-based ordinary copies with no extra status reads when a renamed branch's old name is reused, and pins only explicit other-branch copies", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    await at.start("t-reused", "Make the footer blue.", repo.id);
    const work = at.folders("t-reused").work;
    const clone = await git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const old = await git(work, ["branch", "--show-current"]);
    let workTip: string;
    try {
      writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
      workTip = await commit(work, "feat: a red footer");
    } finally {
      turn1.open();
    }
    await expect.poll(() => home.tasks.get("t-reused")?.activity).toBe("idle");
    await expect.poll(() => home.tasks.get("t-reused")?.shape?.home_copy?.sha).toBe(workTip);

    // Rename the marked branch and create an unmarked branch at project.main under the old name.
    const renamed = "inf/footer-renamed";
    await git(work, ["branch", "-m", old, renamed]);
    await git(work, ["branch", old, project.main]);
    expect(await git(clone, ["config", "--get", `branch.${renamed}.infinitaryTask`])).toBe(
      "t-reused",
    );

    const requestedBranches: Array<string | undefined> = [];
    let statusCalls = 0;
    const realAsk = home.devices.ask.bind(home.devices);
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:status") statusCalls += 1;
      if (args[1] === "inf:working-copy:bundle") {
        requestedBranches.push((args[2] as [{ branch?: string }])[0]?.branch);
      }
      return realAsk(...args);
    });
    try {
      await expect(home.placed.bringBranchHome("t-reused", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined]);
      expect(statusCalls).toBe(0);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(workTip);
      expect(home.tasks.get("t-reused")?.shape?.home_copy?.sha).toBe(workTip);

      // Restore the original branch name, complete a rebuild onto REBUILT, then rename REBUILT
      // and reuse REBUILT at project.main.
      await git(work, ["branch", "-D", old]);
      await git(work, ["branch", "-m", renamed, old]);
      await git(work, ["switch", "--quiet", "-c", REBUILT, project.main]);
      writeFileSync(join(work, "footer.html"), "<footer>blue</footer>\n");
      const tip = await commit(work, "feat: a blue footer");
      expect(
        await home.placed.rebuildBranch("t-reused", at.deviceId, old, REBUILT, () => {
          home.tasks.delivery.moveOwnBranch("t-reused", {
            to: REBUILT,
            formerHead: workTip,
            text: "Rebuilt on main.",
          });
          return undefined;
        }),
      ).toEqual({ outcome: "moved" });
      expect(home.tasks.get("t-reused")?.shape?.branch_rebuild).toBeUndefined();
      expect(home.tasks.get("t-reused")?.shape?.home_copy).toBeUndefined();
      // rebuildBranch reads status once to confirm from and capture fromHead; ordinary
      // bringBranchHome calls before and after the rebuild make zero status RPCs.
      const statusAfterRebuild = statusCalls;
      expect(statusAfterRebuild).toBe(1);

      await expect(home.placed.bringBranchHome("t-reused", true)).resolves.toBe(project.home);
      expect(await git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
      expect(home.tasks.get("t-reused")?.shape?.home_copy?.sha).toBe(tip);

      const rebuiltRenamed = "inf/footer-rebuilt-renamed";
      await git(work, ["branch", "-m", REBUILT, rebuiltRenamed]);
      await git(work, ["branch", REBUILT, project.main]);
      await expect(home.placed.bringBranchHome("t-reused", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined, undefined, undefined]);
      expect(statusCalls).toBe(statusAfterRebuild);
      expect(await git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
      expect(home.tasks.get("t-reused")?.shape?.home_copy?.sha).toBe(tip);

      // Explicit other-branch copies still pin their named branch onto checkedOutRefFor.
      const other = "inf/footer-other";
      await git(work, ["switch", "--quiet", "-c", other, project.main]);
      writeFileSync(join(work, "footer.html"), "<footer>green</footer>\n");
      const otherTip = await commit(work, "feat: a green footer");
      await expect(home.placed.bringBranchHome("t-reused", true, other)).resolves.toBe(
        project.home,
      );
      expect(requestedBranches).toEqual([undefined, undefined, undefined, other]);
      expect(await git(project.home, ["rev-parse", checkedOutRefFor("t-reused")])).toBe(otherTip);
      expect(await git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
      expect(home.tasks.get("t-reused")?.shape?.home_copy?.sha).toBe(tip);
    } finally {
      askSpy.mockRestore();
    }
  });

  // Intent: INA-191 findings & captain choices (verify, pause-and-verify): recovery must verify
  // the worker's sole marked branch before clearing branch_rebuild or starting another adopt
  // (rejecting no-op restores on renamed rebuilt branches and duplicate marks `[old, extra]`),
  // recover cleanly from lost restore replies, and check working-copy-marked-branches before
  // sending any mutating restore order on an older worker.
  it("verifies the worker's sole marked branch before clearing recovery, rejects duplicate marks, and checks capability before restoring an older worker", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    await at.start("t-verify", "Make the footer blue.", repo.id);
    const work = at.folders("t-verify").work;
    const clone = await git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const old = await git(work, ["branch", "--show-current"]);
    let oldTip: string;
    try {
      writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
      oldTip = await commit(work, "feat: a red footer");
    } finally {
      turn1.open();
    }
    await expect.poll(() => home.tasks.get("t-verify")?.activity).toBe("idle");
    await expect.poll(() => home.tasks.get("t-verify")?.shape?.home_copy?.sha).toBe(oldTip);

    const rebuilt1 = "inf/footer-rebuilt-one";
    const rebuilt1Renamed = "inf/footer-rebuilt-one-renamed";
    const rebuilt2 = "inf/footer-rebuilt-two";
    const extraMark = "inf/footer-extra-mark";
    await git(work, ["switch", "--quiet", "-c", rebuilt1, project.main]);

    const realAsk = home.devices.ask.bind(home.devices);
    let adoptMode: "normal" | "drop-before" | "drop-reply" | "drop-restore-reply" = "drop-reply";
    let dropNextRestore = true;
    const bundleCalls: Array<string | undefined> = [];
    const adoptRequests: Array<{ from: string; to: string; restore?: boolean }> = [];
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:adopt-branch") {
        const req = (args[2] as [{ from: string; to: string; restore?: boolean }])[0];
        adoptRequests.push({
          from: req.from,
          to: req.to,
          ...(req.restore ? { restore: true } : {}),
        });
        if (req.restore && dropNextRestore) {
          dropNextRestore = false;
          throw new Error("Connection dropped.");
        }
        if (!req.restore && adoptMode === "drop-reply") {
          await realAsk(...args);
          throw new Error("Reply dropped.");
        }
        if (req.restore && adoptMode === "drop-restore-reply") {
          await realAsk(...args);
          throw new Error("Restore reply dropped.");
        }
        if (adoptMode === "drop-before") throw new Error("Connection dropped.");
      }
      if (args[1] === "inf:working-copy:bundle") {
        bundleCalls.push((args[2] as [{ branch?: string }])[0]?.branch);
      }
      return realAsk(...args);
    });
    try {
      // Part A: adopt took effect on worker, reply dropped, restore failed; worker then renames
      // the marked rebuilt branch so restore becomes a no-op returning {ok:true}.
      const failed = await home.placed.rebuildBranch(
        "t-verify",
        at.deviceId,
        old,
        rebuilt1,
        () => undefined,
      );
      expect(failed).toMatchObject({ outcome: "failed", error: "Reply dropped." });
      expect(failed?.outcome === "failed" && failed.restoreError).toMatch(
        /could not be confirmed/i,
      );
      expect(home.tasks.get("t-verify")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuilt1,
        fromHead: oldTip,
      });

      await git(work, ["branch", "-m", rebuilt1, rebuilt1Renamed]);
      expect(
        await git(clone, ["config", "--get", `branch.${rebuilt1Renamed}.infinitaryTask`]),
      ).toBe("t-verify");

      // Even though restore(rebuilt1 -> old) now returns {ok:true} as a no-op, status.markedBranches
      // reports [rebuilt1Renamed] !== [old], so recovery stays armed and touches nothing.
      adoptMode = "normal";
      await expect(home.placed.bringBranchHome("t-verify", false)).resolves.toBe(project.home);
      await expect(home.placed.bringBranchHome("t-verify", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(bundleCalls).toEqual([]);
      expect(home.tasks.get("t-verify")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuilt1,
        fromHead: oldTip,
      });
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-verify")?.shape?.home_copy?.sha).toBe(oldTip);

      // A second rebuild onto rebuilt2 must refuse without starting another adoption or leaving two marks.
      await git(work, ["switch", "--quiet", "-c", rebuilt2, project.main]);
      const blocked = await home.placed.rebuildBranch(
        "t-verify",
        at.deviceId,
        old,
        rebuilt2,
        () => undefined,
      );
      expect(blocked).toMatchObject({ outcome: "failed" });
      expect(adoptRequests.some((req) => req.to === rebuilt2 && !req.restore)).toBe(false);
      await expect(
        git(clone, ["config", "--get", `branch.${rebuilt2}.infinitaryTask`]),
      ).rejects.toThrow();
      expect(home.tasks.get("t-verify")?.shape?.branch_rebuild?.to).toBe(rebuilt1);

      // Once the renamed rebuilt branch is back under rebuilt1, restore moves the mark back to old,
      // status.markedBranches confirms [old], branch_rebuild clears, and ordinary copies resume.
      await git(work, ["branch", "-m", rebuilt1Renamed, rebuilt1]);
      await expect(home.placed.bringBranchHome("t-verify", true)).resolves.toBe(project.home);
      expect(home.tasks.get("t-verify")?.shape?.branch_rebuild).toBeUndefined();
      expect(bundleCalls).toEqual([undefined]);
      expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe(
        "t-verify",
      );
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-verify")?.shape?.home_copy?.sha).toBe(oldTip);

      // Part B: post-adopt refusal where worker actually restores old, but restore's reply drops.
      await git(work, ["switch", "--quiet", rebuilt2]);
      adoptMode = "drop-restore-reply";
      const refused = await home.placed.rebuildBranch(
        "t-verify",
        at.deviceId,
        old,
        rebuilt2,
        () => "Refused by approval.",
      );
      expect(refused).toMatchObject({ outcome: "refused", refused: "Refused by approval." });
      expect(refused?.outcome === "refused" && refused.restoreError).toMatch(
        /could not be confirmed/i,
      );
      expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe(
        "t-verify",
      );

      // Part C: duplicate marks `[old, extraMark]` both carry t-verify's mark while branch_rebuild
      // is persisted; recovery requires `old` to be the SOLE marked branch (not merely present).
      adoptMode = "normal";
      await git(work, ["branch", extraMark, project.main]);
      await git(clone, ["config", `branch.${extraMark}.infinitaryTask`, "t-verify"]);
      const bundlesBeforeDup = bundleCalls.length;
      const adoptsBeforeDup = adoptRequests.length;
      await expect(home.placed.bringBranchHome("t-verify", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(bundleCalls.length).toBe(bundlesBeforeDup);
      expect(home.tasks.get("t-verify")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuilt2,
        fromHead: oldTip,
      });
      const dupRebuild = await home.placed.rebuildBranch(
        "t-verify",
        at.deviceId,
        old,
        rebuilt2,
        () => undefined,
      );
      expect(dupRebuild).toMatchObject({ outcome: "failed" });
      expect(
        adoptRequests.slice(adoptsBeforeDup).some((req) => req.to === rebuilt2 && !req.restore),
      ).toBe(false);

      // Unmarking extraMark leaves old as the sole marked branch holding oldTip; recovery clears
      // branch_rebuild even when a dropped restore reply left it pending, and copies resume.
      await git(clone, ["config", "--unset-all", `branch.${extraMark}.infinitaryTask`]);
      adoptMode = "drop-before";
      await expect(home.placed.bringBranchHome("t-verify", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      adoptMode = "normal";
      await expect(home.placed.bringBranchHome("t-verify", true)).resolves.toBe(project.home);
      expect(home.tasks.get("t-verify")?.shape?.branch_rebuild).toBeUndefined();
      expect(bundleCalls).toEqual([undefined, undefined]);
    } finally {
      askSpy.mockRestore();
    }

    // Part D: older worker without working-copy-marked-branches (even when it still lists
    // working-copy-adopt-branch) refuses new rebuilds and holds an existing branch_rebuild closed
    // WITHOUT sending any mutating restore order or bundle order until updated.
    await at.restartComputer({ changes: changesWithout("working-copy-marked-branches") });
    await expect
      .poll(() =>
        home.devices.version(at.deviceId)?.changes?.includes("working-copy-marked-branches"),
      )
      .toBe(false);
    await at.inReach("t-verify");
    const olderRefusal = await home.placed.rebuildBranch(
      "t-verify",
      at.deviceId,
      old,
      rebuilt2,
      () => undefined,
    );
    expect(olderRefusal).toMatchObject({ outcome: "failed" });
    expect(olderRefusal?.outcome === "failed" && olderRefusal.error).toMatch(/Infinitary update/i);
    expect(home.tasks.get("t-verify")?.shape?.branch_rebuild).toBeUndefined();

    // Put the worker's mark on rebuilt2 and arm branch_rebuild, then verify zero adopt-branch or
    // bundle RPCs are sent while working-copy-marked-branches is absent.
    await git(clone, ["config", `branch.${rebuilt2}.infinitaryTask`, "t-verify"]);
    await git(clone, ["config", "--unset-all", `branch.${old}.infinitaryTask`]);
    home.tasks.placement.setBranchRebuild("t-verify", {
      deviceId: at.deviceId,
      from: old,
      to: rebuilt2,
      fromHead: oldTip,
    });
    const olderRealAsk = home.devices.ask.bind(home.devices);
    const olderOrders: string[] = [];
    const olderSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1].startsWith("inf:working-copy:")) olderOrders.push(args[1]);
      return olderRealAsk(...args);
    });
    try {
      await expect(home.placed.bringBranchHome("t-verify", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(olderOrders).toEqual([]);
    } finally {
      olderSpy.mockRestore();
    }
    expect(home.tasks.get("t-verify")?.shape?.branch_rebuild).toEqual({
      deviceId: at.deviceId,
      from: old,
      to: rebuilt2,
      fromHead: oldTip,
    });
    expect(await git(clone, ["config", "--get", `branch.${rebuilt2}.infinitaryTask`])).toBe(
      "t-verify",
    );
    await expect(git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).rejects.toThrow();
    expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
    expect(home.tasks.get("t-verify")?.shape?.home_copy?.sha).toBe(oldTip);

    // Once updated, recovery restores old, confirms [old] holding oldTip, clears branch_rebuild,
    // and resumes ordinary copying.
    await at.restartComputer({ changes: CONTRACT_CHANGES.names });
    await expect
      .poll(() =>
        home.devices.version(at.deviceId)?.changes?.includes("working-copy-marked-branches"),
      )
      .toBe(true);
    await at.inReach("t-verify");
    await expect(home.placed.bringBranchHome("t-verify", true)).resolves.toBe(project.home);
    expect(home.tasks.get("t-verify")?.shape?.branch_rebuild).toBeUndefined();
    expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe("t-verify");
    await expect(
      git(clone, ["config", "--get", `branch.${rebuilt2}.infinitaryTask`]),
    ).rejects.toThrow();
    expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
    expect(home.tasks.get("t-verify")?.shape?.home_copy?.sha).toBe(oldTip);
  });

  // Intent: INA-191 findings (restore-can-verify-an-unrelated-reused-name,
  // inconsistent-pending-rebuild-does-not-fail-closed,
  // invalid-rebuild-can-clear-without-trustworthy-commit,
  // marked-branch-list-breaks-ordinary-worker-status): restore refuses without moving any mark
  // when the unmarked old branch name was renamed and reused at main, status rejects an unrelated
  // reused branch marked at main, malformed/mismatched/self-move branch_rebuild records issue zero
  // restore orders and stay armed when home_copy evidence is missing or contradicted by home's ref,
  // and ordinary status, checkout and retirement still succeed beside a >255-char marked nested ref.
  it("refuses to restore onto an unrelated reused old branch name, fails closed on missing or conflicting invalid-record commit evidence, and keeps ordinary status working beside a long marked ref", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    await at.start("t-guard", "Make the footer blue.", repo.id);
    const work = at.folders("t-guard").work;
    const clone = await git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const old = await git(work, ["branch", "--show-current"]);
    let oldTip: string;
    try {
      writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
      oldTip = await commit(work, "feat: a red footer");

      // Part 0: invalid branch_rebuild with missing home_copy evidence (both when refs/heads/<old>
      // is absent on home AND when an untied refs/heads/<old> exists at project.main) must fail
      // closed with ZERO restore or bundle orders even while the worker's sole marked branch is old.
      expect(home.tasks.get("t-guard")?.shape?.home_copy).toBeUndefined();
      const missingRealAsk = home.devices.ask.bind(home.devices);
      const missingOrders: string[] = [];
      const missingSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
        if (args[1].startsWith("inf:working-copy:")) missingOrders.push(args[1]);
        return missingRealAsk(...args);
      });
      try {
        home.tasks.placement.setBranchRebuild("t-guard", {
          deviceId: "other-device",
          from: old,
          to: "inf/footer-guard-missing",
          fromHead: oldTip,
        });
        await expect(home.placed.bringBranchHome("t-guard", true)).rejects.toThrow(
          /could not be confirmed/i,
        );
        expect(missingOrders).toEqual([]);
        expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toBeDefined();

        // Even if an untied refs/heads/<old> exists on home at project.main while home_copy is
        // still absent, invalid recovery must stay closed with zero restore or bundle orders.
        await git(project.home, ["update-ref", `refs/heads/${old}`, project.main]);
        await expect(home.placed.bringBranchHome("t-guard", true)).rejects.toThrow(
          /could not be confirmed/i,
        );
        expect(missingOrders).toEqual([]);
        expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toBeDefined();
      } finally {
        missingSpy.mockRestore();
        await git(project.home, ["update-ref", "-d", `refs/heads/${old}`]).catch(() => undefined);
        home.tasks.placement.setBranchRebuild("t-guard", null);
      }
    } finally {
      turn1.open();
    }
    await expect.poll(() => home.tasks.get("t-guard")?.activity).toBe("idle");
    await expect.poll(() => home.tasks.get("t-guard")?.shape?.home_copy?.sha).toBe(oldTip);

    const oldSaved = "inf/footer-guard-old-saved";
    const rebuilt = "inf/footer-guard-rebuilt";
    const rebuiltOther = "inf/footer-guard-rebuilt-other";
    await git(work, ["switch", "--quiet", "-c", rebuilt, project.main]);

    const realAsk = home.devices.ask.bind(home.devices);
    let dropAdoptReply = true;
    let dropNextRestore = true;
    const adoptRequests: Array<{ from: string; to: string; restore?: boolean }> = [];
    const bundleCalls: Array<string | undefined> = [];
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:adopt-branch") {
        const req = (args[2] as [{ from: string; to: string; restore?: boolean }])[0];
        adoptRequests.push({
          from: req.from,
          to: req.to,
          ...(req.restore ? { restore: true } : {}),
        });
        if (req.restore && dropNextRestore) {
          dropNextRestore = false;
          throw new Error("Connection dropped.");
        }
        if (!req.restore && dropAdoptReply) {
          dropAdoptReply = false;
          await realAsk(...args);
          throw new Error("Reply dropped.");
        }
      }
      if (args[1] === "inf:working-copy:bundle") {
        bundleCalls.push((args[2] as [{ branch?: string }])[0]?.branch);
      }
      return realAsk(...args);
    });
    try {
      // Part A: interrupted adopt moves worker mark to rebuilt; worker then renames unmarked old
      // to oldSaved and creates an unrelated branch named old at project.main.
      const interrupted = await home.placed.rebuildBranch(
        "t-guard",
        at.deviceId,
        old,
        rebuilt,
        () => undefined,
      );
      expect(interrupted).toMatchObject({ outcome: "failed", error: "Reply dropped." });
      expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuilt,
        fromHead: oldTip,
      });

      await git(work, ["branch", "-m", old, oldSaved]);
      await git(work, ["branch", old, project.main]);

      // Restore must refuse to mark unrelated old at project.main; mark stays on rebuilt, old stays
      // unmarked, no bundle runs, and home's refs/heads/<old> and home_copy stay at oldTip.
      await expect(home.placed.bringBranchHome("t-guard", false)).resolves.toBe(project.home);
      await expect(home.placed.bringBranchHome("t-guard", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      const blockedSecond = await home.placed.rebuildBranch(
        "t-guard",
        at.deviceId,
        old,
        rebuiltOther,
        () => undefined,
      );
      expect(blockedSecond).toMatchObject({ outcome: "failed" });
      expect(adoptRequests.some((req) => req.to === rebuiltOther && !req.restore)).toBe(false);
      expect(bundleCalls).toEqual([]);
      expect(await git(clone, ["config", "--get", `branch.${rebuilt}.infinitaryTask`])).toBe(
        "t-guard",
      );
      await expect(
        git(clone, ["config", "--get", `branch.${old}.infinitaryTask`]),
      ).rejects.toThrow();
      expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuilt,
        fromHead: oldTip,
      });
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-guard")?.shape?.home_copy?.sha).toBe(oldTip);

      // Even if someone manually moves the mark onto the unrelated reused old at project.main
      // (making restore a no-op), status holdsExpected: false still blocks copying over oldTip.
      await git(clone, ["config", "--unset-all", `branch.${rebuilt}.infinitaryTask`]);
      await git(clone, ["config", `branch.${old}.infinitaryTask`, "t-guard"]);
      await expect(home.placed.bringBranchHome("t-guard", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(bundleCalls).toEqual([]);
      expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuilt,
        fromHead: oldTip,
      });
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-guard")?.shape?.home_copy?.sha).toBe(oldTip);

      // Putting the original old branch back at oldTip with rebuilt marked restores cleanly.
      await git(clone, ["config", "--unset-all", `branch.${old}.infinitaryTask`]);
      await git(work, ["branch", "-D", old]);
      await git(work, ["branch", "-m", oldSaved, old]);
      await git(clone, ["config", `branch.${rebuilt}.infinitaryTask`, "t-guard"]);
      await expect(home.placed.bringBranchHome("t-guard", true)).resolves.toBe(project.home);
      expect(bundleCalls).toEqual([undefined]);
      expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toBeUndefined();
      expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe("t-guard");
      await expect(
        git(clone, ["config", "--get", `branch.${rebuilt}.infinitaryTask`]),
      ).rejects.toThrow();
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-guard")?.shape?.home_copy?.sha).toBe(oldTip);

      // Part B: inconsistent, malformed and self-move branch_rebuild records must issue ZERO
      // restore orders and stay armed while the worker's mark diverges or holds an unrelated commit.
      await git(clone, ["config", `branch.${rebuilt}.infinitaryTask`, "t-guard"]);
      await git(clone, ["config", "--unset-all", `branch.${old}.infinitaryTask`]);
      const invalidRecords: unknown[] = [
        { deviceId: at.deviceId },
        { deviceId: at.deviceId, from: "inf/other-source", to: rebuilt, fromHead: oldTip },
        { deviceId: "other-device", from: old, to: rebuilt, fromHead: oldTip },
        { deviceId: at.deviceId, from: old, to: old, fromHead: oldTip },
      ];
      for (const invalid of invalidRecords) {
        const adoptsBefore = adoptRequests.length;
        const bundlesBefore = bundleCalls.length;
        home.tasks.placement.setBranchRebuild("t-guard", invalid as never);
        await expect(home.placed.bringBranchHome("t-guard", true)).rejects.toThrow(
          /could not be confirmed/i,
        );
        expect(adoptRequests.length).toBe(adoptsBefore);
        expect(bundleCalls.length).toBe(bundlesBefore);
        expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toBeDefined();
        expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
        expect(home.tasks.get("t-guard")?.shape?.home_copy?.sha).toBe(oldTip);
      }

      // Self-move while old IS genuinely marked at oldTip with its task remote: issues ZERO
      // restore orders, preserves both old's mark and task remote, verifies [old] holding oldTip,
      // and clears the invalid record cleanly.
      await git(clone, ["config", `branch.${old}.infinitaryTask`, "t-guard"]);
      await git(clone, ["config", "--unset-all", `branch.${rebuilt}.infinitaryTask`]);
      await inheritWorktreeRemotes(clone, work, { origin: project.origin }, old);
      const ownRemote = taskRemoteName(old);
      const remoteUrlBefore = await git(clone, ["config", "--get", `remote.${ownRemote}.url`]);
      expect(remoteUrlBefore).toBe(project.origin);
      const adoptsBeforeSelf = adoptRequests.length;
      home.tasks.placement.setBranchRebuild("t-guard", {
        deviceId: at.deviceId,
        from: old,
        to: old,
        fromHead: oldTip,
      } as never);
      await expect(home.placed.bringBranchHome("t-guard", true)).resolves.toBe(project.home);
      expect(adoptRequests.length).toBe(adoptsBeforeSelf);
      expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toBeUndefined();
      expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe("t-guard");
      expect(await git(clone, ["config", "--get", `remote.${ownRemote}.url`])).toBe(
        remoteUrlBefore,
      );
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-guard")?.shape?.home_copy?.sha).toBe(oldTip);

      // Inconsistent record while worker marks an unrelated reused old at project.main still fails
      // closed against home_copy.sha (oldTip) with zero restore or bundle orders sent.
      await git(work, ["branch", "-m", old, oldSaved]);
      await git(work, ["branch", old, project.main]);
      await git(clone, ["config", "--unset-all", `branch.${oldSaved}.infinitaryTask`]);
      await git(clone, ["config", `branch.${old}.infinitaryTask`, "t-guard"]);
      const adoptsBeforeUnrelated = adoptRequests.length;
      const bundlesBeforeUnrelated = bundleCalls.length;
      home.tasks.placement.setBranchRebuild("t-guard", {
        deviceId: "other-device",
        from: old,
        to: rebuilt,
        fromHead: oldTip,
      });
      await expect(home.placed.bringBranchHome("t-guard", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(adoptRequests.length).toBe(adoptsBeforeUnrelated);
      expect(bundleCalls.length).toBe(bundlesBeforeUnrelated);
      expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toBeDefined();
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-guard")?.shape?.home_copy?.sha).toBe(oldTip);

      // Part C: conflicting home commit evidence (home's refs/heads/<old> reused at project.main
      // contradicting home_copy.sha === oldTip) must fail closed with ZERO restore or bundle
      // orders both when the worker holds unrelated project.main AND when it holds genuine oldTip.
      await git(project.home, ["update-ref", `refs/heads/${old}`, project.main]);
      const adoptsBeforeConflict1 = adoptRequests.length;
      const bundlesBeforeConflict1 = bundleCalls.length;
      await expect(home.placed.bringBranchHome("t-guard", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(adoptRequests.length).toBe(adoptsBeforeConflict1);
      expect(bundleCalls.length).toBe(bundlesBeforeConflict1);
      expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toBeDefined();
      expect(home.tasks.get("t-guard")?.shape?.home_copy?.sha).toBe(oldTip);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(project.main);

      // Restore genuine old at oldTip on the worker; home's conflicting ref STILL keeps the guard
      // closed so neither restore nor bundle runs until the contradiction is resolved.
      await git(clone, ["config", "--unset-all", `branch.${old}.infinitaryTask`]);
      await git(work, ["branch", "-D", old]);
      await git(work, ["branch", "-m", oldSaved, old]);
      await git(clone, ["config", `branch.${old}.infinitaryTask`, "t-guard"]);
      const adoptsBeforeConflict2 = adoptRequests.length;
      const bundlesBeforeConflict2 = bundleCalls.length;
      await expect(home.placed.bringBranchHome("t-guard", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(adoptRequests.length).toBe(adoptsBeforeConflict2);
      expect(bundleCalls.length).toBe(bundlesBeforeConflict2);
      expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toBeDefined();
      expect(home.tasks.get("t-guard")?.shape?.home_copy?.sha).toBe(oldTip);

      // Part D: ordinary status, checkout and retirement over the real paired RPC parser succeed
      // even when a Git-valid nested branch longer than 255 characters carries the task's mark
      // while a short branch is checked out, while rebuild recovery still fails closed.
      await git(project.home, ["update-ref", `refs/heads/${old}`, oldTip]);
      home.tasks.placement.setBranchRebuild("t-guard", null);
      await git(work, ["switch", "--quiet", old]);
      const longMarked = `inf/${Array.from({ length: 14 }, (_, i) => `seg${i}-${"a".repeat(16)}`).join("/")}`;
      expect(longMarked.length).toBeGreaterThan(255);
      await git(work, ["branch", longMarked, project.main]);
      await git(clone, ["config", `branch.${longMarked}.infinitaryTask`, "t-guard"]);

      expect(await home.placed.checkedOut("t-guard")).toMatchObject({
        branch: old,
        head: oldTip,
        dirty: false,
      });
      expect(await home.placed.unpushed("t-guard", project.main)).toMatchObject({
        head: oldTip,
      });
      const ordinaryStatus = await home.devices.ask(at.deviceId, "inf:working-copy:status", [
        { task: "t-guard" },
      ]);
      expect(ordinaryStatus).toMatchObject({ present: true });
      expect(ordinaryStatus).not.toHaveProperty("markedBranches");

      // With branch_rebuild armed, opt-in markedBranches verification still fails closed rather
      // than ignoring the long marked branch.
      const bundlesBeforeLong = bundleCalls.length;
      home.tasks.placement.setBranchRebuild("t-guard", {
        deviceId: "other-device",
        from: old,
        to: rebuilt,
        fromHead: oldTip,
      });
      await expect(home.placed.bringBranchHome("t-guard", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(bundleCalls.length).toBe(bundlesBeforeLong);
      expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toBeDefined();

      // Retirement reads ordinary worker status without markedBranches and cleans up cleanly.
      home.tasks.close("t-guard", { status: "dropped", reason: "cancelled", actor: "host" });
      await expect(home.placed.retireClosedCopy("t-guard")).resolves.toBe("removed");
      expect(home.tasks.get("t-guard")?.workspaceState).toBe("removed");
      expect(home.tasks.get("t-guard")?.shape?.branch_rebuild).toBeUndefined();
    } finally {
      askSpy.mockRestore();
    }
  });

  // Intent: INA-191 findings & captain choice (restart: reconcile): a home restart after the
  // worker confirmed adopt-branch (before moveOwnBranch committed) or after a lost adopt reply
  // must preserve branch_rebuild in SQLite, protect refs/heads/<old> and home_copy while
  // unconfirmed, and reconcile back to old before resuming mark-based ordinary copies.
  it("reconciles an interrupted rebuild across a home restart whether the worker confirmed before moveOwnBranch or lost its reply", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    await at.start("t-restart", "Make the footer blue.", repo.id);
    const work = at.folders("t-restart").work;
    const clone = await git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const old = await git(work, ["branch", "--show-current"]);
    let oldTip: string;
    try {
      writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
      oldTip = await commit(work, "feat: a red footer");
    } finally {
      turn1.open();
    }
    await expect.poll(() => home.tasks.get("t-restart")?.activity).toBe("idle");
    await expect.poll(() => home.tasks.get("t-restart")?.shape?.home_copy?.sha).toBe(oldTip);

    // Part A: worker confirms adopt-branch, then home crashes before moveOwnBranch commits.
    const rebuiltCrash = "inf/footer-rebuilt-crash";
    await git(work, ["switch", "--quiet", "-c", rebuiltCrash, project.main]);
    const adoptConfirmed = gate();
    const realAsk = home.devices.ask.bind(home.devices);
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:adopt-branch") {
        const req = (args[2] as [{ restore?: boolean }])[0];
        if (req.restore) throw new Error("Process stopping before restore.");
        const res = await realAsk(...args);
        adoptConfirmed.open();
        return res;
      }
      return realAsk(...args);
    });
    try {
      await expect(
        home.placed.rebuildBranch("t-restart", at.deviceId, old, rebuiltCrash, () => {
          throw new Error("Simulated crash before moveOwnBranch.");
        }),
      ).rejects.toThrow("Simulated crash before moveOwnBranch.");
      await adoptConfirmed.held;
      expect(await git(clone, ["config", "--get", `branch.${rebuiltCrash}.infinitaryTask`])).toBe(
        "t-restart",
      );
      expect(home.tasks.get("t-restart")?.branch).toBe(old);
      expect(home.tasks.get("t-restart")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuiltCrash,
        fromHead: oldTip,
      });
    } finally {
      askSpy.mockRestore();
    }

    await at.restartHome();
    await at.inReach("t-restart");
    const restarted = at.home();
    expect(restarted.tasks.get("t-restart")?.shape?.branch_rebuild).toEqual({
      deviceId: at.deviceId,
      from: old,
      to: rebuiltCrash,
      fromHead: oldTip,
    });
    const restartedAsk = restarted.devices.ask.bind(restarted.devices);
    const rebuiltReplyLost = "inf/footer-rebuilt-reply-lost";
    let dropRestore = true;
    const afterRestartBranches: Array<string | undefined> = [];
    const restartedSpy = vi.spyOn(restarted.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:adopt-branch" && dropRestore) {
        throw new Error("Connection dropped.");
      }
      if (args[1] === "inf:working-copy:bundle") {
        afterRestartBranches.push((args[2] as [{ branch?: string }])[0]?.branch);
      }
      return restartedAsk(...args);
    });
    try {
      await expect(restarted.placed.bringBranchHome("t-restart", false)).resolves.toBe(
        project.home,
      );
      await expect(restarted.placed.bringBranchHome("t-restart", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(afterRestartBranches).toEqual([]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(restarted.tasks.get("t-restart")?.shape?.home_copy?.sha).toBe(oldTip);

      // Once the worker responds after restart, bringBranchHome reconciles back to old, clears
      // branch_rebuild, and resumes ordinary mark-based copies.
      dropRestore = false;
      await expect(restarted.placed.bringBranchHome("t-restart", true)).resolves.toBe(project.home);
      expect(afterRestartBranches).toEqual([undefined]);
      expect(restarted.tasks.get("t-restart")?.shape?.branch_rebuild).toBeUndefined();
      expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe(
        "t-restart",
      );
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(restarted.tasks.get("t-restart")?.shape?.home_copy?.sha).toBe(oldTip);

      // Confirm ordinary mark-based copy is not stuck pinned to old after restart reconciliation.
      const renamedAfter = "inf/footer-after-restart-renamed";
      await git(work, ["branch", "-m", old, renamedAfter]);
      await git(work, ["branch", old, project.main]);
      await expect(restarted.placed.bringBranchHome("t-restart", true)).resolves.toBe(project.home);
      expect(afterRestartBranches).toEqual([undefined, undefined]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(restarted.tasks.get("t-restart")?.shape?.home_copy?.sha).toBe(oldTip);

      // Part B: adopt takes effect on worker, its reply drops, immediate restore fails, and home
      // restarts; branch_rebuild still survives in SQLite and reconciles once the worker answers.
      await git(work, ["branch", "-D", old]);
      await git(work, ["branch", "-m", renamedAfter, old]);
      await git(work, ["switch", "--quiet", "-c", rebuiltReplyLost, project.main]);
      restartedSpy.mockImplementation(async (...args) => {
        if (args[1] === "inf:working-copy:adopt-branch") {
          const req = (args[2] as [{ restore?: boolean }])[0];
          if (req.restore) throw new Error("Connection dropped.");
          await restartedAsk(...args);
          throw new Error("Reply dropped.");
        }
        return restartedAsk(...args);
      });
      const lostReply = await restarted.placed.rebuildBranch(
        "t-restart",
        at.deviceId,
        old,
        rebuiltReplyLost,
        () => undefined,
      );
      expect(lostReply).toMatchObject({ outcome: "failed", error: "Reply dropped." });
      expect(
        await git(clone, ["config", "--get", `branch.${rebuiltReplyLost}.infinitaryTask`]),
      ).toBe("t-restart");
      expect(restarted.tasks.get("t-restart")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuiltReplyLost,
        fromHead: oldTip,
      });
    } finally {
      restartedSpy.mockRestore();
    }

    await at.restartHome();
    await at.inReach("t-restart");
    const restarted2 = at.home();
    expect(restarted2.tasks.get("t-restart")?.shape?.branch_rebuild).toEqual({
      deviceId: at.deviceId,
      from: old,
      to: rebuiltReplyLost,
      fromHead: oldTip,
    });
    const restarted2Ask = restarted2.devices.ask.bind(restarted2.devices);
    let dropRestore2 = true;
    const afterRestart2Branches: Array<string | undefined> = [];
    const restarted2Spy = vi
      .spyOn(restarted2.devices, "ask")
      .mockImplementation(async (...args) => {
        if (args[1] === "inf:working-copy:adopt-branch" && dropRestore2) {
          throw new Error("Connection dropped.");
        }
        if (args[1] === "inf:working-copy:bundle") {
          afterRestart2Branches.push((args[2] as [{ branch?: string }])[0]?.branch);
        }
        return restarted2Ask(...args);
      });
    try {
      await expect(restarted2.placed.bringBranchHome("t-restart", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(afterRestart2Branches).toEqual([]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(restarted2.tasks.get("t-restart")?.shape?.home_copy?.sha).toBe(oldTip);

      dropRestore2 = false;
      await expect(restarted2.placed.bringBranchHome("t-restart", true)).resolves.toBe(
        project.home,
      );
      expect(afterRestart2Branches).toEqual([undefined]);
      expect(restarted2.tasks.get("t-restart")?.shape?.branch_rebuild).toBeUndefined();
      expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe(
        "t-restart",
      );
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(restarted2.tasks.get("t-restart")?.shape?.home_copy?.sha).toBe(oldTip);
    } finally {
      restarted2Spy.mockRestore();
    }
  });

  // Intent: INA-191 findings (uncommitted-computer-move-clears-branch-pin,
  // placement-stamp-scans-history-without-isolated-regression,
  // adoption-file-cleanup-interrupts-retirement): branch_rebuild stays intact across unfinished
  // moves and blocks moveOut until verified, clears atomically on commitComputerMove (including
  // round-trips without retireMoved and with zero timeline scans), and clears atomically on
  // retirement/forget with no separate journal file.
  it("keeps branch_rebuild across unfinished moves, verifies before moveOut, and clears it atomically on committed moves and retirement", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)), {
      runsHere: true,
      signedInTo: [computerAccount("acct_placed_move", PROVIDER)],
      served: [{ accountId: "acct_placed_move", models: [{ provider: PROVIDER, id: MODEL }] }],
    });
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    await at.start("t-move-pin", "Make the footer blue.", repo.id);
    const work = at.folders("t-move-pin").work;
    const clone = await git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const old = await git(work, ["branch", "--show-current"]);
    let oldTip: string;
    try {
      writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
      oldTip = await commit(work, "feat: a red footer");
    } finally {
      turn1.open();
    }
    await expect.poll(() => home.tasks.get("t-move-pin")?.activity).toBe("idle");
    await expect.poll(() => home.tasks.get("t-move-pin")?.shape?.home_copy?.sha).toBe(oldTip);

    // Leave an unresolved branch_rebuild with the worker's mark on rebuiltAtMain.
    const rebuiltAtMain = "inf/footer-move-rebuilt";
    await git(work, ["switch", "--quiet", "-c", rebuiltAtMain, project.main]);
    await git(clone, ["config", `branch.${rebuiltAtMain}.infinitaryTask`, "t-move-pin"]);
    await git(clone, ["config", "--unset-all", `branch.${old}.infinitaryTask`]);
    home.tasks.placement.setBranchRebuild("t-move-pin", {
      deviceId: at.deviceId,
      from: old,
      to: rebuiltAtMain,
      fromHead: oldTip,
    });

    const realAsk = home.devices.ask.bind(home.devices);
    let blockRestore = true;
    const adoptCalls: unknown[] = [];
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:adopt-branch") {
        adoptCalls.push(args[2]);
        if (blockRestore) throw new Error("Connection dropped.");
      }
      return realAsk(...args);
    });
    try {
      // While the worker's mark cannot be confirmed back on old, TaskMoves fails packing without
      // moving the task and preserves branch_rebuild.
      expect(
        await home.supervisor.moves.requestComputerMove("t-move-pin", RUNS_ON_THIS_MAC, "captain"),
      ).toMatchObject({ ok: true });
      await expect
        .poll(() => home.tasks.get("t-move-pin")?.shape?.computer_move?.problem, {
          timeout: 15_000,
        })
        .toMatch(/could not be confirmed/i);
      expect(await home.supervisor.moves.cancelComputerMove("t-move-pin", "captain")).toMatchObject(
        { ok: true },
      );
      await expect
        .poll(() => home.tasks.get("t-move-pin")?.shape?.computer_move, { timeout: 15_000 })
        .toBeUndefined();
      expect(home.tasks.get("t-move-pin")?.deviceId).toBe(at.deviceId);
      expect(home.tasks.get("t-move-pin")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuiltAtMain,
        fromHead: oldTip,
      });

      // Direct moveOut also refuses to pack the uncommitted rebuild while unconfirmed.
      const pack = join(home.paths.crewmatesDir, "t-move-pin", "move", "blocked.pack");
      await expect(home.placed.moveOut(at.deviceId, "t-move-pin", "blocked", pack)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(home.tasks.get("t-move-pin")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuiltAtMain,
        fromHead: oldTip,
      });

      // A failing moveIn before commitComputerMove leaves branch_rebuild intact.
      await expect(
        home.placed.moveIn(at.deviceId, "t-move-pin", "failed-in", {
          repoId: repo.id,
          head: oldTip,
          branch: old,
          pack,
        }),
      ).rejects.toThrow();
      expect(home.tasks.get("t-move-pin")?.shape?.branch_rebuild).toEqual({
        deviceId: at.deviceId,
        from: old,
        to: rebuiltAtMain,
        fromHead: oldTip,
      });

      // Once reachable, moveOut reconciles the mark back to old (never packing the uncommitted
      // rebuilt branch while it is checked out), and once back on old it packs old cleanly.
      blockRestore = false;
      await expect(
        home.placed.moveOut(at.deviceId, "t-move-pin", "reconciled-wrong-checkout", pack),
      ).rejects.toThrow(new RegExp(`not its own branch ${old}`));
      expect(home.tasks.get("t-move-pin")?.shape?.branch_rebuild).toBeUndefined();
      expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe(
        "t-move-pin",
      );
      await git(work, ["switch", "--quiet", old]);
      const out = await home.placed.moveOut(at.deviceId, "t-move-pin", "reconciled", pack);
      expect(out.branch).toBe(old);

      // Re-arm branch_rebuild and commit a round-trip move off and back onto the same computer and
      // branch WITHOUT retireMoved: commitComputerMove clears branch_rebuild atomically so the next
      // bringBranchHome sends no restore and makes no extra timeline scans.
      home.tasks.placement.setBranchRebuild("t-move-pin", {
        deviceId: at.deviceId,
        from: old,
        to: "inf/footer-never-adopted",
        fromHead: oldTip,
      });
      const adoptsBeforeCommit = adoptCalls.length;
      home.tasks.placement.commitComputerMove("t-move-pin", {
        deviceId: null,
        repoDir: project.home,
        worktreeDir: "",
        branch: old,
        move: {
          from: at.deviceId,
          to: RUNS_ON_THIS_MAC,
          by: "captain",
          at: Date.now(),
          phase: "retiring",
        },
        actor: "captain",
        text: "Moved to this Mac.",
      });
      expect(home.tasks.get("t-move-pin")?.shape?.branch_rebuild).toBeUndefined();
      home.tasks.placement.commitComputerMove("t-move-pin", {
        deviceId: at.deviceId,
        repoDir: project.home,
        worktreeDir: "",
        branch: old,
        move: {
          from: RUNS_ON_THIS_MAC,
          to: at.deviceId,
          by: "captain",
          at: Date.now() + 1,
          phase: "retiring",
        },
        actor: "captain",
        text: "Moved back to the worker.",
      });
      home.tasks.placement.setComputerMove("t-move-pin", null);

      await expect(home.placed.bringBranchHome("t-move-pin", true)).resolves.toBe(project.home);
      expect(adoptCalls.length).toBe(adoptsBeforeCommit);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
    } finally {
      askSpy.mockRestore();
    }

    // Closing and retiring or forgetting clears branch_rebuild atomically with workspace removal.
    home.tasks.placement.setBranchRebuild("t-move-pin", {
      deviceId: at.deviceId,
      from: old,
      to: rebuiltAtMain,
      fromHead: oldTip,
    });
    home.tasks.close("t-move-pin", { status: "dropped", reason: "cancelled", actor: "host" });
    await expect(home.placed.retireClosedCopy("t-move-pin")).resolves.toBe("removed");
    expect(home.tasks.get("t-move-pin")?.workspaceState).toBe("removed");
    expect(home.tasks.get("t-move-pin")?.shape?.branch_rebuild).toBeUndefined();
  });
});
