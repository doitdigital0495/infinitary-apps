import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertSafeTargetRepo,
  DEFAULT_ALLOWLIST_PATH,
  evaluateForkSnapshot,
  planVariableChanges,
  planWorkflowChanges,
} from "../scripts/fork-actions-apply.ts";
import { phoneJobMinutes, phoneMacPace } from "../scripts/phone-deadlines.ts";
import { phoneSimulatorSkip } from "../scripts/phone-test-plan.ts";

const allowlist = JSON.parse(readFileSync(DEFAULT_ALLOWLIST_PATH, "utf8"));
const trackedVariables = Object.entries(allowlist.variables as Record<string, string>).map(
  ([name, value]) => ({
    name,
    value,
  }),
);

describe("fork-actions allowlist and apply planner", () => {
  it("lists only existing workflow files and excludes upstream-only workflows", () => {
    const repoRoot = path.resolve(path.dirname(DEFAULT_ALLOWLIST_PATH), "../..");
    expect(allowlist.requirePublic).toBe(true);
    expect(allowlist.forkPrContributorApproval).toBe("all_external_contributors");
    expect(allowlist.activeWorkflows.length).toBeGreaterThan(0);

    for (const relPath of allowlist.activeWorkflows) {
      expect(existsSync(path.join(repoRoot, relPath))).toBe(true);
    }

    // Upstream-only release, intake, and pull_request_target workflows stay excluded.
    expect(allowlist.activeWorkflows).not.toContain(".github/workflows/main.yml");
    expect(allowlist.activeWorkflows).not.toContain(".github/workflows/release.yml");
    expect(allowlist.activeWorkflows).not.toContain(".github/workflows/careful-review-check.yml");
    expect(allowlist.activeWorkflows).not.toContain(".github/workflows/contributor-agreement.yml");
  });

  // Only merge commits, so an upstream sync keeps upstream's tags in fork main's history.
  it("lets the fork merge a change only by a merge commit and plans the fix when squash is allowed", () => {
    const squashing = evaluateForkSnapshot(
      {
        repo: {
          full_name: "example-user/infinitary-apps",
          private: false,
          allow_merge_commit: true,
          allow_squash_merge: true,
          allow_rebase_merge: false,
        },
        permissions: { enabled: true, allowed_actions: "all" },
        approval: { approval_policy: "all_external_contributors" },
        workflows: allowlist.activeWorkflows.map((wfPath: string, idx: number) => ({
          id: idx + 1,
          path: wfPath,
          state: "active",
        })),
        variables: trackedVariables,
      },
      allowlist,
    );
    expect(squashing.writes).toEqual([
      {
        method: "PATCH",
        path: "/repos/example-user/infinitary-apps",
        body: { allow_merge_commit: true, allow_squash_merge: false, allow_rebase_merge: false },
      },
    ]);
  });

  it("refuses upstream and non-public repositories", () => {
    expect(() =>
      assertSafeTargetRepo({ full_name: "infinitary-labs/infinitary-apps", private: false }),
    ).toThrow(/upstream/i);
    expect(() =>
      assertSafeTargetRepo({ full_name: "example-user/infinitary-apps", private: true }),
    ).toThrow(/non-public/i);
    expect(() =>
      assertSafeTargetRepo({ full_name: "example-user/infinitary-apps", private: false }),
    ).not.toThrow();
    expect(() =>
      assertSafeTargetRepo({ full_name: "doitdigital0495/miko-crew", private: false }),
    ).not.toThrow();
  });

  it("plans disables for non-allowlisted active workflows and enables for allowlisted disabled ones", () => {
    const workflows = [
      { id: 1, path: ".github/workflows/ci.yml", state: "disabled_manually" },
      { id: 2, path: ".github/workflows/docs-site.yml", state: "active" },
      { id: 3, path: ".github/workflows/release.yml", state: "active" },
      { id: 4, path: ".github/workflows/waiting-on-author.yml", state: "disabled_fork" },
    ];

    const plan = planWorkflowChanges(workflows, allowlist);
    expect(plan.enable).toEqual([
      { id: 1, path: ".github/workflows/ci.yml", state: "disabled_manually" },
    ]);
    expect(plan.disable).toEqual([
      { id: 3, path: ".github/workflows/release.yml", state: "active" },
    ]);
    expect(plan.drift).toHaveLength(2);
  });

  it("evaluates a fork snapshot into github_write calls and detects zero drift", () => {
    const inSync = evaluateForkSnapshot(
      {
        repo: {
          full_name: "example-user/infinitary-apps",
          private: false,
          ...allowlist.repoSettings,
        },
        permissions: { enabled: true, allowed_actions: "all" },
        approval: { approval_policy: "all_external_contributors" },
        workflows: allowlist.activeWorkflows.map((wfPath: string, idx: number) => ({
          id: idx + 1,
          path: wfPath,
          state: "active",
        })),
        variables: trackedVariables,
      },
      allowlist,
    );
    expect(inSync.inSync).toBe(true);
    expect(inSync.writes).toEqual([]);

    const drifted = evaluateForkSnapshot(
      {
        repo: { full_name: "example-user/infinitary-apps", private: false },
        permissions: { enabled: false, allowed_actions: "all" },
        approval: { approval_policy: "first_time_contributors" },
        workflows: [{ id: 99, path: ".github/workflows/release.yml", state: "active" }],
        variables: trackedVariables,
      },
      allowlist,
    );
    expect(drifted.inSync).toBe(false);
    expect(drifted.writes).toHaveLength(4);
    expect(drifted.writes).toContainEqual({
      method: "PATCH",
      path: "/repos/example-user/infinitary-apps",
      body: { allow_merge_commit: true, allow_squash_merge: false, allow_rebase_merge: false },
    });
  });

  // GitHub stops a job on its hosted runners at 360 minutes whatever its
  // timeout-minutes say, so the fork's pace keeps its longest phone job inside.
  it("keeps the fork's phone Macs on GitHub's hosted queue at a pace whose longest job fits GitHub's limit, skipping the simulators they cannot hold", () => {
    const queues = JSON.parse(allowlist.variables.MAC_QUEUES);
    expect([queues.phone, queues.phone_small]).toEqual(["xcode-27", "xcode-27"]);
    const pace = phoneMacPace(allowlist.variables.PHONE_MAC_PACE);
    expect(pace).toBeGreaterThan(1);
    expect(phoneJobMinutes({ builds: true, pace }).job).toBeLessThanOrEqual(360);
    // Their 3 processors cannot hold one simulated device, so the fork's phone jobs skip their simulator passes there.
    expect(
      phoneSimulatorSkip(allowlist.variables.PHONE_SMALL_MAC, {
        processors: 3,
        memoryBytes: 7 * 1024 ** 3,
      }),
    ).toBeDefined();
  });

  // The fork's phone check runs on GitHub's hosted Macs only with MAC_QUEUES
  // naming them and PHONE_MAC_PACE stretching its limits for their speed.
  it("creates a missing tracked variable, rewrites a differing one and leaves the owner's others alone", () => {
    const tracked = {
      MAC_QUEUES: '{"phone":"xcode-27","phone_small":"xcode-27"}',
      PHONE_MAC_PACE: "5",
    };
    const fork = [
      { name: "MAC_QUEUES", value: '{"phone":"xcode-27","phone_small":"xcode-27"}' },
      { name: "OWN_SETTING", value: "kept" },
    ];
    expect(planVariableChanges(fork, { ...allowlist, variables: tracked })).toEqual({
      create: [{ name: "PHONE_MAC_PACE", value: "5" }],
      update: [],
    });
    expect(
      planVariableChanges([...fork, { name: "PHONE_MAC_PACE", value: "3" }], {
        ...allowlist,
        variables: tracked,
      }),
    ).toEqual({ create: [], update: [{ name: "PHONE_MAC_PACE", value: "5", actual: "3" }] });

    const repo = {
      full_name: "example-user/infinitary-apps",
      private: false,
      ...allowlist.repoSettings,
    };
    const snapshot = {
      repo,
      permissions: { enabled: true, allowed_actions: "all" },
      approval: { approval_policy: "all_external_contributors" },
      workflows: [],
      variables: [{ name: "PHONE_MAC_PACE", value: "3" }],
    };
    const planned = evaluateForkSnapshot(snapshot, {
      ...allowlist,
      activeWorkflows: [],
      variables: tracked,
    });
    expect(planned.inSync).toBe(false);
    expect(planned.writes).toEqual([
      {
        method: "POST",
        path: "/repos/example-user/infinitary-apps/actions/variables",
        body: { name: "MAC_QUEUES", value: '{"phone":"xcode-27","phone_small":"xcode-27"}' },
      },
      {
        method: "PATCH",
        path: "/repos/example-user/infinitary-apps/actions/variables/PHONE_MAC_PACE",
        body: { name: "PHONE_MAC_PACE", value: "5" },
      },
    ]);
  });
});
