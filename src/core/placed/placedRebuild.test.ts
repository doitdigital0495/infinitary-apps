import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
import { crewmatePlacedDir } from "../paths";
import { git } from "../workspace/git";
import { checkedOutRefFor, WorkspaceService } from "../workspace/workspaceService";
import { BranchAdoption } from "./branchAdoption";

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

  // Intent: INA-191 round-2/3 findings (branch-pin-outlives-unconfirmed-adopt,
  // unresolved-rebuild-binding-lost-on-restart, lost-restore-reply-blocks-normal-copies), an app
  // bug fix: uncertain adopt/restore outcomes persist across home restarts, leave the last good
  // ref and checkpoint untouched while the worker cannot confirm them, resolve automatically via
  // restore once the worker answers (recovering from lost restore replies and restarts), and
  // preserve an earlier confirmed rebuild pin across non-matching no-op restores.
  it("recovers unconfirmed adopt or restore across lost replies and home restarts while ignoring non-matching restores", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    const turn1 = gate();
    model([{ held: turn1.held, text: "Started on the footer." }]);
    await at.start("t-ambig", "Make the footer blue.", repo.id);
    const work = at.folders("t-ambig").work;
    const clone = await git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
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
    // marked branch and reusing its name at main must not overwrite home's ref or checkpoint while
    // unresolved, and once the worker answers again, bringBranchHome resolves via restore and
    // resumes ordinary mark-based copies automatically.
    const rebuiltDropped = "inf/footer-rebuilt-dropped";
    await git(work, ["branch", rebuiltDropped, project.main]);
    const realAsk = home.devices.ask.bind(home.devices);
    let adoptMode: "normal" | "drop-before" | "drop-reply" = "drop-before";
    const requestedBranches: Array<string | undefined> = [];
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:adopt-branch") {
        if (adoptMode === "drop-before") throw new Error("Connection dropped.");
        if (adoptMode === "drop-reply") {
          await realAsk(...args);
          throw new Error("Reply dropped.");
        }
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

      // Once the worker answers again, bringBranchHome resolves the unknown binding on its own
      // without needing another adoptBranch call, and follows the worker's mark (renamed -> oldTip).
      adoptMode = "normal";
      await expect(home.placed.bringBranchHome("t-ambig", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-ambig")?.shape?.home_copy?.sha).toBe(oldTip);

      // Part B: a later non-matching no-op restore never clears an earlier confirmed rebuild pin,
      // and a lost restore reply recovers on the next ordinary copy once the worker answers.
      await git(work, ["branch", "-D", old]);
      await git(work, ["branch", "-m", renamed, old]);
      const rebuilt1 = "inf/footer-rebuilt-one";
      const rebuilt2 = "inf/footer-rebuilt-two";
      await git(work, ["switch", "--quiet", "-c", rebuilt1, project.main]);
      await home.placed.adoptBranch("t-ambig", old, rebuilt1);

      await expect(home.placed.adoptBranch("t-ambig", old, rebuilt2)).rejects.toThrow();
      await home.placed.adoptBranch("t-ambig", rebuilt2, old, true);
      await expect(home.placed.bringBranchHome("t-ambig", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined, old]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(home.tasks.get("t-ambig")?.shape?.home_copy?.sha).toBe(oldTip);

      // Worker actually restores old, but its reply is lost; while adopt-branch keeps dropping,
      // bringBranchHome touches nothing, and once reachable again it resolves and resumes normal copies.
      adoptMode = "drop-reply";
      await expect(home.placed.adoptBranch("t-ambig", rebuilt1, old, true)).rejects.toThrow(
        "Reply dropped.",
      );
      expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe("t-ambig");
      adoptMode = "drop-before";
      await expect(home.placed.bringBranchHome("t-ambig", false)).resolves.toBe(project.home);
      await expect(home.placed.bringBranchHome("t-ambig", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(requestedBranches).toEqual([undefined, old]);

      adoptMode = "normal";
      await expect(home.placed.bringBranchHome("t-ambig", true)).resolves.toBe(project.home);
      expect(requestedBranches).toEqual([undefined, old, undefined]);

      // Part C: lost adopt reply + failed restore followed by a full home restart still protects
      // refs/heads/<old> and shape.home_copy from the worker's already-marked rebuilt branch.
      const rebuiltRestart = "inf/footer-rebuilt-restart";
      await git(work, ["switch", "--quiet", "-c", rebuiltRestart, project.main]);
      adoptMode = "drop-reply";
      await expect(home.placed.adoptBranch("t-ambig", old, rebuiltRestart)).rejects.toThrow(
        "Reply dropped.",
      );
      adoptMode = "drop-before";
      await expect(home.placed.adoptBranch("t-ambig", rebuiltRestart, old, true)).rejects.toThrow(
        "Connection dropped.",
      );
      expect(await git(clone, ["config", "--get", `branch.${rebuiltRestart}.infinitaryTask`])).toBe(
        "t-ambig",
      );
      const adoptionFile = join(crewmatePlacedDir(home.paths, "t-ambig"), "branch-adoption.json");
      expect(existsSync(adoptionFile)).toBe(true);
    } finally {
      askSpy.mockRestore();
    }

    await at.restartHome();
    await at.inReach("t-ambig");
    const restarted = at.home();
    const restartedAsk = restarted.devices.ask.bind(restarted.devices);
    let dropAfterRestart = true;
    const afterRestartBranches: Array<string | undefined> = [];
    const restartedSpy = vi.spyOn(restarted.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:adopt-branch" && dropAfterRestart) {
        throw new Error("Connection dropped.");
      }
      if (args[1] === "inf:working-copy:bundle") {
        afterRestartBranches.push((args[2] as [{ branch?: string }])[0]?.branch);
      }
      return restartedAsk(...args);
    });
    try {
      await expect(restarted.placed.bringBranchHome("t-ambig", false)).resolves.toBe(project.home);
      await expect(restarted.placed.bringBranchHome("t-ambig", true)).rejects.toThrow(
        /could not be confirmed/i,
      );
      expect(afterRestartBranches).toEqual([]);
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(restarted.tasks.get("t-ambig")?.shape?.home_copy?.sha).toBe(oldTip);

      // Once the worker responds after restart, bringBranchHome finishes the restore and lands oldTip.
      dropAfterRestart = false;
      await expect(restarted.placed.bringBranchHome("t-ambig", true)).resolves.toBe(project.home);
      expect(afterRestartBranches).toEqual([undefined]);
      expect(await git(clone, ["config", "--get", `branch.${old}.infinitaryTask`])).toBe("t-ambig");
      expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(oldTip);
      expect(restarted.tasks.get("t-ambig")?.shape?.home_copy?.sha).toBe(oldTip);
      expect(
        existsSync(join(crewmatePlacedDir(restarted.paths, "t-ambig"), "branch-adoption.json")),
      ).toBe(false);
    } finally {
      restartedSpy.mockRestore();
    }
  });

  // Intent: INA-191 round-2/3 findings (uncommitted-computer-move-clears-branch-pin,
  // placement-stamp-scans-history-without-isolated-regression), an app bug fix: ordinary copies
  // without an adoption entry avoid placement-stamp timeline reads, moveOut and moveIn must not
  // clear rebuild pinning before commitComputerMove, committed moves clear pinning, and the
  // placement stamp invalidates stale entries even without retireMoved cleanup.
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

    // Ordinary copies with no adoption entry must not scan the task timeline for a placement stamp.
    const stampSpy = vi.spyOn(BranchAdoption.prototype, "stamp");
    try {
      await expect(home.placed.bringBranchHome("t-move-pin", true)).resolves.toBe(project.home);
      expect(stampSpy).not.toHaveBeenCalled();
    } finally {
      stampSpy.mockRestore();
    }

    const rebuiltAtMain = "inf/footer-move-rebuilt";
    await git(work, ["switch", "--quiet", "-c", rebuiltAtMain, project.main]);
    await home.placed.adoptBranch("t-move-pin", old, rebuiltAtMain);

    const requestedBranches: Array<string | undefined> = [];
    const adoptOrders: unknown[] = [];
    const realAsk = home.devices.ask.bind(home.devices);
    const askSpy = vi.spyOn(home.devices, "ask").mockImplementation(async (...args) => {
      if (args[1] === "inf:working-copy:adopt-branch") adoptOrders.push(args[2]);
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

      // Isolated placement-stamp guard: commit a round-trip move off and back onto the same
      // computer and branch WITHOUT retireMoved running; the stamp alone must invalidate the
      // stale unknown entry so bringBranchHome sends no restore and omits branch.
      let dropNextAdopt = true;
      askSpy.mockImplementation(async (...args) => {
        if (args[1] === "inf:working-copy:adopt-branch") {
          adoptOrders.push(args[2]);
          if (dropNextAdopt) {
            dropNextAdopt = false;
            throw new Error("Connection dropped.");
          }
        }
        if (args[1] === "inf:working-copy:bundle") {
          requestedBranches.push((args[2] as [{ branch?: string }])[0]?.branch);
        }
        return realAsk(...args);
      });
      await expect(
        home.placed.adoptBranch("t-move-pin", rebuiltAtMain, "inf/footer-never-adopted"),
      ).rejects.toThrow("Connection dropped.");
      const adoptionFile = join(
        crewmatePlacedDir(home.paths, "t-move-pin"),
        "branch-adoption.json",
      );
      expect(existsSync(adoptionFile)).toBe(true);
      const adoptCountBeforeMove = adoptOrders.length;

      home.tasks.placement.commitComputerMove("t-move-pin", {
        deviceId: null,
        repoDir: project.home,
        worktreeDir: "",
        branch: rebuiltAtMain,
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
      home.tasks.placement.commitComputerMove("t-move-pin", {
        deviceId: at.deviceId,
        repoDir: project.home,
        worktreeDir: "",
        branch: rebuiltAtMain,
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
      expect(adoptOrders.length).toBe(adoptCountBeforeMove);
      expect(requestedBranches.at(-1)).toBeUndefined();
      expect(existsSync(adoptionFile)).toBe(false);
    } finally {
      failOnce.mockRestore();
      askSpy.mockRestore();
    }
  });

  // Intent: INA-191 round-4 finding (adoption-file-cleanup-interrupts-retirement), an app bug fix:
  // a failure removing an obsolete branch-adoption file must not abort retiredHere, retireMoved,
  // or forget before waking dependents, cleaning home refs, or marking a closed workspace removed.
  it("completes retirement, moved-copy cleanup, and forget when removing an obsolete adoption file fails", async () => {
    const project = await gitProject();
    const at = await world(() => project.forge(Buffer.alloc(0)));
    const home = at.home();
    const { repo } = await adoptHere(home.repos, project.home);
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    model([{ text: "Started on the footer." }]);
    await at.start("t-retire-clean", "Make the footer blue.", repo.id);
    const work = at.folders("t-retire-clean").work;
    const old = await git(work, ["branch", "--show-current"]);
    await expect.poll(() => home.tasks.get("t-retire-clean")?.activity).toBe("idle");
    await expect(home.placed.bringBranchHome("t-retire-clean", true)).resolves.toBe(project.home);
    expect(await git(project.home, ["rev-parse", `refs/heads/${old}`])).toBe(project.main);

    // Replace branch-adoption.json with a directory so non-recursive rmSync throws EISDIR.
    const adoptionFile = join(
      crewmatePlacedDir(home.paths, "t-retire-clean"),
      "branch-adoption.json",
    );
    mkdirSync(adoptionFile, { recursive: true });
    try {
      // 1. retire -> retiredHere still cleans up home's branch ref and marks the task retired.
      home.tasks.close("t-retire-clean", { status: "dropped", reason: "cancelled", actor: "host" });
      await expect(home.placed.retireClosedCopy("t-retire-clean")).resolves.toBe("removed");
      expect(
        await git(project.home, ["for-each-ref", "--format=%(refname)", `refs/heads/${old}`]),
      ).toBe("");
      expect(home.tasks.get("t-retire-clean")?.workspaceState).toBe("removed");

      // 2. forget still marks a closed task's workspace removed even when cleanup throws.
      model([{ text: "Started forget copy." }]);
      await at.start("t-forget-clean", "Check forget cleanup.", repo.id);
      await expect.poll(() => home.tasks.get("t-forget-clean")?.activity).toBe("idle");
      home.tasks.close("t-forget-clean", { status: "dropped", reason: "cancelled", actor: "host" });
      const forgetAdoption = join(
        crewmatePlacedDir(home.paths, "t-forget-clean"),
        "branch-adoption.json",
      );
      mkdirSync(forgetAdoption, { recursive: true });
      try {
        expect(() => home.placed.copies.forget("t-forget-clean")).not.toThrow();
        expect(home.tasks.get("t-forget-clean")?.workspaceState).toBe("removed");
      } finally {
        rmSync(forgetAdoption, { recursive: true, force: true });
      }

      // 3. retireMoved resolves cleanly even when removing an obsolete adoption file fails.
      model([{ text: "Started moved copy." }]);
      await at.start("t-moved-clean", "Check retireMoved cleanup.", repo.id);
      const movedWork = at.folders("t-moved-clean").work;
      const movedOld = await git(movedWork, ["branch", "--show-current"]);
      await expect.poll(() => home.tasks.get("t-moved-clean")?.activity).toBe("idle");
      const movedRebuilt = "inf/footer-moved-rebuilt";
      await git(movedWork, ["switch", "--quiet", "-c", movedRebuilt, project.main]);
      await home.placed.adoptBranch("t-moved-clean", movedOld, movedRebuilt);
      const movedAdoption = join(
        crewmatePlacedDir(home.paths, "t-moved-clean"),
        "branch-adoption.json",
      );
      rmSync(movedAdoption, { force: true });
      mkdirSync(movedAdoption, { recursive: true });
      try {
        home.tasks.placement.setDevice("t-moved-clean", null);
        await expect(
          home.placed.retireMoved(at.deviceId, "t-moved-clean"),
        ).resolves.toBeUndefined();
      } finally {
        rmSync(movedAdoption, { recursive: true, force: true });
      }
    } finally {
      rmSync(adoptionFile, { recursive: true, force: true });
    }
  });
});
