import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertSafeTargetRepo,
  DEFAULT_ALLOWLIST_PATH,
  evaluateForkSnapshot,
  planWorkflowChanges,
} from "../scripts/fork-actions-apply.ts";

const allowlist = JSON.parse(readFileSync(DEFAULT_ALLOWLIST_PATH, "utf8"));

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
        repo: { full_name: "example-user/infinitary-apps", private: false },
        permissions: { enabled: true, allowed_actions: "all" },
        approval: { approval_policy: "all_external_contributors" },
        workflows: allowlist.activeWorkflows.map((wfPath: string, idx: number) => ({
          id: idx + 1,
          path: wfPath,
          state: "active",
        })),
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
      },
      allowlist,
    );
    expect(drifted.inSync).toBe(false);
    expect(drifted.writes).toHaveLength(3);
  });
});
