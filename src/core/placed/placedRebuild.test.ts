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
import { BATCH_OPEN_WORDS } from "../orchestrator/changePublication";
import { git } from "../workspace/git";
import { checkedOutRefFor, WorkspaceService } from "../workspace/workspaceService";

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
    // The rebuilt branch, not the old one, came home and went up under its own name.
    expect(await git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
    expect(await git(project.origin, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
    expect(said(api.requests[asked + 3])).toContain(`Opened the pushed branch ${REBUILT}`);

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
    expect(await git(project.origin, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
  });

  // Intent: INA-64, an app bug fix: adoptBranchThere must serialize with an in-flight
  // bringBranchHome on the task's queue so a rebuild never switches the worker's mark mid-bundle,
  // and moveOwnBranch must clear the old branch's home_copy so away moves never cite the old tip.
  it("waits for an in-flight branch copy home before moving the computer's branch mark and clears the old home copy on rebuild", async () => {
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
    const adoptCalled = gate();
    const afterDeclare = gate();
    const events: string[] = [];
    let heldBundle = false;
    let adoptOrderStarted = false;
    const realAsk = home.devices.ask.bind(home.devices);
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:bundle" && !heldBundle) {
        heldBundle = true;
        bundleEntered.open();
        await bundleRelease.held;
        const result = await realAsk(...args);
        events.push("bundle-done");
        return result;
      }
      if (args[1] === "inf:working-copy:adopt-branch") {
        adoptOrderStarted = true;
        events.push("adopt-start");
      }
      return realAsk(...args);
    });
    const realAdopt = home.placed.copies.adoptBranchThere.bind(home.placed.copies);
    const adoptSpy = vi
      .spyOn(home.placed.copies, "adoptBranchThere")
      .mockImplementation((taskId, from, to, restore) => {
        adoptCalled.open();
        return realAdopt(taskId, from, to, restore);
      });
    try {
      const bringing = home.placed.bringBranchHome("t-serial", true);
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
      await adoptCalled.held;
      // Round-trip over the same connection to prove adoptBranchThere is waiting on the serial
      // queue rather than having already dispatched inf:working-copy:adopt-branch.
      expect((await home.placed.checkedOut("t-serial"))?.branch).toBe(REBUILT);
      expect(adoptOrderStarted).toBe(false);

      bundleRelease.open();
      await expect(bringing).resolves.toBe(project.home);
      await expect.poll(() => api.requests.length - asked).toBe(steps.length);

      expect(events).toEqual(["bundle-done", "adopt-start"]);
      expect(home.tasks.get("t-serial")?.branch).toBe(REBUILT);
      expect(home.tasks.get("t-serial")?.shape?.home_copy).toBeUndefined();
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);

      afterDeclare.open();
      await expect.poll(() => home.tasks.get("t-serial")?.activity).toBe("idle");
      await expect.poll(() => home.tasks.get("t-serial")?.shape?.home_copy?.sha).toBe(project.main);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(await git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(project.main);
    } finally {
      bundleRelease.open();
      afterDeclare.open();
      adoptSpy.mockRestore();
      askSpy.mockRestore();
    }
  });

  // Intent: INA-64 (and review INA-191), an app bug fix: during the rebuild/restore transition
  // after adoptBranchThere moves the worker's mark and before moveOwnBranch updates record.branch
  // (or before a restore finishes), bringBranchHome pins the recorded branch on
  // inf:working-copy:bundle so it never overwrites refs/heads/<old> or fails fetching a mismatched
  // bundle, a late old-branch bring never stamps shape.home_copy after record.branch moved, and
  // once restore or moveOwnBranch finishes, ordinary copies omit branch again.
  it("pins the recorded branch only during a rebuild or restore transition and skips stale home_copy after moveOwnBranch", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    await at.start("t-explicit", "Make the footer blue.", repo.id);
    const work = at.folders("t-explicit").work;
    const old = await git(work, ["branch", "--show-current"]);
    let oldTip: string;
    try {
      writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
      oldTip = await commit(work, "feat: a red footer");
    } finally {
      turn1.open();
    }
    await expect.poll(() => home.tasks.get("t-explicit")?.activity).toBe("idle");
    await expect.poll(() => home.tasks.get("t-explicit")?.shape?.home_copy?.sha).toBe(oldTip);

    // Rebuilt branch at project.main exercises the no-bundle update-ref path while record.branch is still old.
    const rebuiltAtMain = "inf/footer-rebuilt-main";
    await git(work, ["switch", "--quiet", "-c", rebuiltAtMain, project.main]);
    await home.placed.adoptBranch("t-explicit", old, rebuiltAtMain);
    await expect(home.placed.bringBranchHome("t-explicit", true)).resolves.toBe(project.home);
    expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);

    // A restore ends the rebuild transition so ordinary copies go back to omitting branch.
    await home.placed.adoptBranch("t-explicit", rebuiltAtMain, old, true);
    const realAskRestoreCheck = home.devices.ask.bind(home.devices);
    let afterRestoreBranch: string | undefined = "sentinel";
    const restoreSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:bundle") {
        afterRestoreBranch = (args[2] as [{ branch?: string }])[0]?.branch;
      }
      return realAskRestoreCheck(...args);
    });
    try {
      await expect(home.placed.bringBranchHome("t-explicit", true)).resolves.toBe(project.home);
      expect(afterRestoreBranch).toBeUndefined();
    } finally {
      restoreSpy.mockRestore();
    }

    // Unfetched commits on both branches exercise the bundle-transfer path and stale home_copy guard.
    await git(work, ["switch", "--quiet", old]);
    writeFileSync(join(work, "footer.html"), "<footer>crimson</footer>\n");
    const oldTip2 = await commit(work, "feat: deepen the red footer");
    await git(work, ["switch", "--quiet", "-c", REBUILT, project.main]);
    writeFileSync(join(work, "footer.html"), "<footer>blue</footer>\n");
    const tip = await commit(work, "feat: a blue footer");
    await home.placed.adoptBranch("t-explicit", old, REBUILT);

    const bundleEntered = gate();
    const bundleRelease = gate();
    const requestedBranches: Array<string | undefined> = [];
    let heldOnce = false;
    const realAsk = home.devices.ask.bind(home.devices);
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:bundle") {
        requestedBranches.push((args[2] as [{ branch?: string }])[0]?.branch);
        if (!heldOnce) {
          heldOnce = true;
          bundleEntered.open();
          await bundleRelease.held;
        }
      }
      return realAsk(...args);
    });
    try {
      const bringing = home.placed.bringBranchHome("t-explicit", true);
      await bundleEntered.held;
      expect(requestedBranches).toEqual([old]);

      home.tasks.delivery.moveOwnBranch("t-explicit", {
        to: REBUILT,
        formerHead: oldTip2,
        text: "Rebuilt on main.",
      });
      expect(home.tasks.get("t-explicit")?.shape?.home_copy).toBeUndefined();

      bundleRelease.open();
      await expect(bringing).resolves.toBe(project.home);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip2);
      expect(home.tasks.get("t-explicit")?.shape?.home_copy).toBeUndefined();

      await expect(home.placed.bringBranchHome("t-explicit", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([old, undefined]);
    } finally {
      bundleRelease.open();
      askSpy.mockRestore();
    }

    expect(await git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
    expect(home.tasks.get("t-explicit")?.shape?.home_copy?.sha).toBe(tip);
  });

  // Intent: INA-191 review finding (ordinary-copy-uses-unmarked-ref), an app bug fix: ordinary
  // copies must follow the worker's task mark (omitting branch on inf:working-copy:bundle) so a
  // renamed task branch whose former name is reused for an unmarked branch at main never overwrites
  // the home ref or home_copy checkpoint, both normally and after a completed rebuild, while
  // explicit other-branch copies still pin their named branch.
  it("keeps mark-based ordinary copies when the worker renames its branch and reuses the recorded name for an unmarked branch", async () => {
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
    const realAsk = home.devices.ask.bind(home.devices);
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:bundle") {
        requestedBranches.push((args[2] as [{ branch?: string }])[0]?.branch);
      }
      return realAsk(...args);
    });
    try {
      await expect(home.placed.bringBranchHome("t-reused", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(workTip);
      expect(home.tasks.get("t-reused")?.shape?.home_copy?.sha).toBe(workTip);

      // Restore the original branch name, complete a rebuild onto REBUILT, then rename REBUILT
      // and reuse REBUILT at project.main to confirm transition state cleared after moveOwnBranch.
      await git(work, ["branch", "-D", old]);
      await git(work, ["branch", "-m", renamed, old]);
      await git(work, ["switch", "--quiet", "-c", REBUILT, project.main]);
      writeFileSync(join(work, "footer.html"), "<footer>blue</footer>\n");
      const tip = await commit(work, "feat: a blue footer");
      await home.placed.adoptBranch("t-reused", old, REBUILT);
      home.tasks.delivery.moveOwnBranch("t-reused", {
        to: REBUILT,
        formerHead: workTip,
        text: "Rebuilt on main.",
      });
      await expect(home.placed.bringBranchHome("t-reused", true)).resolves.toBe(project.home);
      expect(await git(project.home, ["rev-parse", `refs/heads/${REBUILT}`])).toBe(tip);
      expect(home.tasks.get("t-reused")?.shape?.home_copy?.sha).toBe(tip);

      const rebuiltRenamed = "inf/footer-rebuilt-renamed";
      await git(work, ["branch", "-m", REBUILT, rebuiltRenamed]);
      await git(work, ["branch", REBUILT, project.main]);
      await expect(home.placed.bringBranchHome("t-reused", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined, undefined, undefined]);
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

  // Intent: INA-191 review finding (branch-pin-outlives-unconfirmed-adopt), an app bug fix:
  // a dropped adopt or restore leaves branch ownership unknown so bringBranchHome must leave the
  // last good home ref and home_copy untouched instead of pinning an unmarked reused branch, while
  // a later non-matching no-op restore must never clear an earlier confirmed rebuild pin.
  it("leaves the last good ref and checkpoint untouched on unconfirmed adopt or restore and ignores non-matching restores", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    await at.start("t-ambig", "Make the footer blue.", repo.id);
    const work = at.folders("t-ambig").work;
    const old = await git(work, ["branch", "--show-current"]);
    let oldTip: string;
    try {
      writeFileSync(join(work, "footer.html"), "<footer>red</footer>\n");
      oldTip = await commit(work, "feat: a red footer");
    } finally {
      turn1.open();
    }
    await expect.poll(() => home.tasks.get("t-ambig")?.activity).toBe("idle");
    await expect.poll(() => home.tasks.get("t-ambig")?.shape?.home_copy?.sha).toBe(oldTip);

    // Part A: dropped adopt request and failed restore leave the binding unknown; renaming the
    // marked branch and reusing its name at main must not overwrite home's ref or checkpoint.
    const rebuiltDropped = "inf/footer-rebuilt-dropped";
    await git(work, ["branch", rebuiltDropped, project.main]);
    const realAsk = home.devices.ask.bind(home.devices);
    let dropAdopt = true;
    const requestedBranches: Array<string | undefined> = [];
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:adopt-branch" && dropAdopt) {
        throw new Error("Connection dropped.");
      }
      if (args[1] === "inf:working-copy:bundle") {
        requestedBranches.push((args[2] as [{ branch?: string }])[0]?.branch);
      }
      return realAsk(...args);
    });
    try {
      await expect(home.placed.adoptBranch("t-ambig", old, rebuiltDropped)).rejects.toThrow(
        "Connection dropped.",
      );
      await expect(home.placed.adoptBranch("t-ambig", rebuiltDropped, old, true)).rejects.toThrow(
        "Connection dropped.",
      );
      dropAdopt = false;

      const renamed = "inf/footer-ambig-renamed";
      await git(work, ["branch", "-m", old, renamed]);
      await git(work, ["branch", old, project.main]);

      await expect(home.placed.bringBranchHome("t-ambig", false)).resolves.toBe(project.home);
      await expect(home.placed.bringBranchHome("t-ambig", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(requestedBranches).toEqual([]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-ambig")?.shape?.home_copy?.sha).toBe(oldTip);

      // Resolving the matching attempt restores mark-based ordinary copies.
      await home.placed.adoptBranch("t-ambig", rebuiltDropped, old, true);
      await expect(home.placed.bringBranchHome("t-ambig", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-ambig")?.shape?.home_copy?.sha).toBe(oldTip);

      // Part B: a later non-matching no-op restore never clears an earlier confirmed rebuild pin.
      await git(work, ["branch", "-D", old]);
      await git(work, ["branch", "-m", renamed, old]);
      const rebuilt1 = "inf/footer-rebuilt-one";
      const rebuilt2 = "inf/footer-rebuilt-two";
      await git(work, ["switch", "--quiet", "-c", rebuilt1, project.main]);
      await home.placed.adoptBranch("t-ambig", old, rebuilt1);

      // Attempt a second rebuild to a branch that is not checked out (fails on worker), then run
      // its matching no-op restore; rebuilt1's confirmed pin must stay active.
      await expect(home.placed.adoptBranch("t-ambig", old, rebuilt2)).rejects.toThrow();
      await home.placed.adoptBranch("t-ambig", rebuilt2, old, true);
      await expect(home.placed.bringBranchHome("t-ambig", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined, old]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-ambig")?.shape?.home_copy?.sha).toBe(oldTip);

      // Dropping the matching restore moves rebuilt1 to unknown and leaves ref/checkpoint untouched.
      dropAdopt = true;
      await expect(home.placed.adoptBranch("t-ambig", rebuilt1, old, true)).rejects.toThrow(
        "Connection dropped.",
      );
      dropAdopt = false;
      await expect(home.placed.bringBranchHome("t-ambig", false)).resolves.toBe(project.home);
      await expect(home.placed.bringBranchHome("t-ambig", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(requestedBranches).toEqual([undefined, old]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-ambig")?.shape?.home_copy?.sha).toBe(oldTip);

      // Once the matching restore succeeds, ordinary mark-based copies resume.
      await home.placed.adoptBranch("t-ambig", rebuilt1, old, true);
      await expect(home.placed.bringBranchHome("t-ambig", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined, old, undefined]);
    } finally {
      askSpy.mockRestore();
    }
  });

  // Intent: INA-191 review finding (uncommitted-computer-move-clears-branch-pin), an app bug fix:
  // moveOut and moveIn must not clear rebuild pinning before TaskMoves commits placement, so an
  // unfinished move leaves the task on its original worker with pinning intact, and a committed
  // move clears pinning once placement actually changes.
  it("keeps rebuild pinning across an unfinished computer move and clears it once placement commits", async () => {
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

    const rebuiltAtMain = "inf/footer-move-rebuilt";
    await git(work, ["switch", "--quiet", "-c", rebuiltAtMain, project.main]);
    await home.placed.adoptBranch("t-move-pin", old, rebuiltAtMain);

    const requestedBranches: Array<string | undefined> = [];
    const realAsk = home.devices.ask.bind(home.devices);
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:bundle") {
        requestedBranches.push((args[2] as [{ branch?: string }])[0]?.branch);
      }
      return realAsk(...args);
    });
    const failOnce = vi
      .spyOn(WorkspaceService.prototype, "createTaskWorktree")
      .mockRejectedValueOnce(new Error("destination disk full"));
    try {
      // Unfinished move through TaskMoves: moveOut packs the worker, destination fails before
      // commitComputerMove, and the task stays on its original worker with pinning intact.
      expect(
        await home.supervisor.moves.requestComputerMove("t-move-pin", RUNS_ON_THIS_MAC, "captain"),
      ).toMatchObject({ ok: true });
      await expect
        .poll(() => home.tasks.get("t-move-pin")?.shape?.computer_move, { timeout: 15_000 })
        .toBeUndefined();
      expect(home.tasks.get("t-move-pin")?.deviceId).toBe(at.deviceId);
      expect(home.tasks.get("t-move-pin")?.branch).toBe(old);

      await expect(home.placed.bringBranchHome("t-move-pin", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined, old]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-move-pin")?.shape?.home_copy?.sha).toBe(oldTip);

      // Direct moveIn before commitComputerMove also leaves pinning intact.
      const pack = join(home.paths.crewmatesDir, "t-move-pin", "move", "uncommitted.pack");
      const out = await home.placed.moveOut(at.deviceId, "t-move-pin", "uncommitted", pack);
      await home.placed.moveIn(at.deviceId, "t-move-pin", "uncommitted", {
        repoId: repo.id,
        head: out.head,
        branch: out.branch,
        pack,
      });
      await expect(home.placed.bringBranchHome("t-move-pin", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined, old, undefined, old]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-move-pin")?.shape?.home_copy?.sha).toBe(oldTip);

      // Once a move commits placement, pinning clears and a later copy back on the worker is
      // mark-based (omitting branch).
      expect(
        await home.supervisor.moves.requestComputerMove("t-move-pin", RUNS_ON_THIS_MAC, "captain"),
      ).toMatchObject({ ok: true });
      await expect
        .poll(() => home.tasks.get("t-move-pin")?.shape?.computer_move, { timeout: 15_000 })
        .toBeUndefined();
      expect(home.tasks.get("t-move-pin")?.deviceId ?? null).toBeNull();
      expect(home.tasks.get("t-move-pin")?.branch).toBe(rebuiltAtMain);

      expect(
        await home.supervisor.moves.requestComputerMove("t-move-pin", at.deviceId, "captain"),
      ).toMatchObject({ ok: true });
      await expect
        .poll(() => home.tasks.get("t-move-pin")?.shape?.computer_move, { timeout: 15_000 })
        .toBeUndefined();
      expect(home.tasks.get("t-move-pin")?.deviceId).toBe(at.deviceId);
      expect(home.tasks.get("t-move-pin")?.branch).toBe(rebuiltAtMain);

      await expect(home.placed.bringBranchHome("t-move-pin", true)).resolves.toBe(project.home);
      expect(requestedBranches.at(-1)).toBeUndefined();

      // Even returning to the same computer and branch after committed moves clears stale
      // adoption tracking from the earlier placement.
      let dropNextAdopt = true;
      askSpy.mockImplementation(async (...args) => {
        if (args[1] === "inf:working-copy:adopt-branch" && dropNextAdopt) {
          dropNextAdopt = false;
          throw new Error("Connection dropped.");
        }
        if (args[1] === "inf:working-copy:bundle") {
          requestedBranches.push((args[2] as [{ branch?: string }])[0]?.branch);
        }
        return realAsk(...args);
      });
      await expect(
        home.placed.adoptBranch("t-move-pin", rebuiltAtMain, "inf/footer-never-adopted"),
      ).rejects.toThrow("Connection dropped.");
      await expect(home.placed.bringBranchHome("t-move-pin", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(
        await home.supervisor.moves.requestComputerMove("t-move-pin", RUNS_ON_THIS_MAC, "captain"),
      ).toMatchObject({ ok: true });
      await expect
        .poll(() => home.tasks.get("t-move-pin")?.shape?.computer_move, { timeout: 15_000 })
        .toBeUndefined();
      expect(
        await home.supervisor.moves.requestComputerMove("t-move-pin", at.deviceId, "captain"),
      ).toMatchObject({ ok: true });
      await expect
        .poll(() => home.tasks.get("t-move-pin")?.shape?.computer_move, { timeout: 15_000 })
        .toBeUndefined();
      expect(home.tasks.get("t-move-pin")?.deviceId).toBe(at.deviceId);
      expect(home.tasks.get("t-move-pin")?.branch).toBe(rebuiltAtMain);
      await expect(home.placed.bringBranchHome("t-move-pin", true)).resolves.toBe(project.home);
      expect(requestedBranches.at(-1)).toBeUndefined();
    } finally {
      failOnce.mockRestore();
      askSpy.mockRestore();
    }
  });
});
