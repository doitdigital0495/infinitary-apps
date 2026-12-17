#!/usr/bin/env node
/**
 * Apply or verify the fork's GitHub Actions workflow allowlist and settings
 * against the GitHub REST API.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ALLOWLIST_PATH = path.resolve(__dirname, "../infra/fork-actions/allowlist.json");

export interface RepoMetadata {
  full_name?: string;
  private?: boolean;
}

export interface WorkflowInfo {
  id: number;
  path: string;
  state: string;
}

export interface AllowlistConfig {
  requirePublic: boolean;
  actionsPermissions: {
    enabled: boolean;
    allowed_actions: string;
  };
  forkPrContributorApproval: string;
  activeWorkflows: string[];
}

/**
 * Validate that the target repository is a non-upstream public fork.
 */
export function assertSafeTargetRepo(repo: RepoMetadata): void {
  const fullName = String(repo?.full_name ?? "");
  if (!fullName || !fullName.includes("/")) {
    throw new Error(`Invalid repository metadata: missing full_name (${fullName}).`);
  }
  const owner = fullName.split("/")[0] ?? "";
  if (owner.toLowerCase() === "infinitary-labs") {
    throw new Error(`Refusing to modify upstream repository ${fullName}.`);
  }
  if (repo.private !== false) {
    throw new Error(
      `Refusing to enable GitHub-hosted runners on non-public repository ${fullName}.`,
    );
  }
}

/**
 * Compute workflow enable/disable actions from current workflow states and the allowlist.
 */
export function planWorkflowChanges(workflows: WorkflowInfo[], allowlist: AllowlistConfig) {
  const allowed = new Set(allowlist.activeWorkflows);
  const enable: WorkflowInfo[] = [];
  const disable: WorkflowInfo[] = [];
  const drift: Array<{ id: number; path: string; actual: string; expected: string }> = [];

  for (const wf of workflows) {
    const shouldBeActive = allowed.has(wf.path);
    if (shouldBeActive && wf.state !== "active") {
      enable.push({ id: wf.id, path: wf.path, state: wf.state });
      drift.push({ id: wf.id, path: wf.path, actual: wf.state, expected: "active" });
    } else if (!shouldBeActive && wf.state === "active") {
      disable.push({ id: wf.id, path: wf.path, state: wf.state });
      drift.push({ id: wf.id, path: wf.path, actual: wf.state, expected: "disabled_manually" });
    }
  }

  return { enable, disable, drift };
}

async function githubRequest<T>(
  token: string,
  method: string,
  apiPath: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`https://api.github.com${apiPath}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  const data = text ? (JSON.parse(text) as T & { message?: string }) : (null as T);
  if (!res.ok) {
    const message = (data as { message?: string } | null)?.message ?? text;
    throw new Error(`${method} ${apiPath} failed (${res.status}): ${message}`);
  }
  return data;
}

async function listAllWorkflows(token: string, repoFullName: string): Promise<WorkflowInfo[]> {
  const all: WorkflowInfo[] = [];
  for (let page = 1; ; page += 1) {
    const res = await githubRequest<{ total_count?: number; workflows?: WorkflowInfo[] }>(
      token,
      "GET",
      `/repos/${repoFullName}/actions/workflows?per_page=100&page=${page}`,
    );
    const items = res?.workflows ?? [];
    all.push(...items);
    if (all.length >= (res?.total_count ?? 0) || items.length === 0) break;
  }
  return all;
}

function parseArgs(argv: string[]) {
  const args = {
    mode: "verify" as "verify" | "apply",
    repo: process.env.GITHUB_REPOSITORY ?? "",
    allowlist: DEFAULT_ALLOWLIST_PATH,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--apply") args.mode = "apply";
    else if (arg === "--verify") args.mode = "verify";
    else if (arg === "--repo" && next) {
      args.repo = next;
      i += 1;
    } else if (arg === "--allowlist" && next) {
      args.allowlist = next;
      i += 1;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "";
  if (!args.repo) throw new Error("Missing --repo <owner/name> or GITHUB_REPOSITORY.");
  if (!token) throw new Error("Missing GITHUB_TOKEN or GH_TOKEN.");

  const allowlist = JSON.parse(readFileSync(args.allowlist, "utf8")) as AllowlistConfig;
  const repo = await githubRequest<RepoMetadata>(token, "GET", `/repos/${args.repo}`);
  assertSafeTargetRepo(repo);

  if (args.mode === "apply") {
    await githubRequest(
      token,
      "PUT",
      `/repos/${args.repo}/actions/permissions`,
      allowlist.actionsPermissions,
    );
    await githubRequest(
      token,
      "PUT",
      `/repos/${args.repo}/actions/permissions/fork-pr-contributor-approval`,
      { approval_policy: allowlist.forkPrContributorApproval },
    );

    const workflows = await listAllWorkflows(token, args.repo);
    const plan = planWorkflowChanges(workflows, allowlist);
    for (const wf of plan.enable) {
      await githubRequest(token, "PUT", `/repos/${args.repo}/actions/workflows/${wf.id}/enable`);
    }
    for (const wf of plan.disable) {
      await githubRequest(token, "PUT", `/repos/${args.repo}/actions/workflows/${wf.id}/disable`);
    }
  }

  // Always read back and verify final settings and workflow states.
  const perms = await githubRequest<{ enabled: boolean; allowed_actions: string }>(
    token,
    "GET",
    `/repos/${args.repo}/actions/permissions`,
  );
  const approval = await githubRequest<{ approval_policy: string }>(
    token,
    "GET",
    `/repos/${args.repo}/actions/permissions/fork-pr-contributor-approval`,
  );
  const workflows = await listAllWorkflows(token, args.repo);
  const { drift } = planWorkflowChanges(workflows, allowlist);

  const errors: string[] = [];
  if (perms.enabled !== allowlist.actionsPermissions.enabled) {
    errors.push(
      `actions.enabled is ${perms.enabled}, expected ${allowlist.actionsPermissions.enabled}`,
    );
  }
  if (perms.allowed_actions !== allowlist.actionsPermissions.allowed_actions) {
    errors.push(
      `allowed_actions is ${perms.allowed_actions}, expected ${allowlist.actionsPermissions.allowed_actions}`,
    );
  }
  if (approval.approval_policy !== allowlist.forkPrContributorApproval) {
    errors.push(
      `fork-pr-contributor-approval is ${approval.approval_policy}, expected ${allowlist.forkPrContributorApproval}`,
    );
  }
  for (const d of drift) {
    errors.push(`${d.path} is ${d.actual}, expected ${d.expected}`);
  }

  if (errors.length > 0) {
    throw new Error(`Verification failed for ${args.repo}:\n- ${errors.join("\n- ")}`);
  }

  console.log(
    JSON.stringify(
      {
        repo: args.repo,
        mode: args.mode,
        enabled: perms.enabled,
        approval_policy: approval.approval_policy,
        total_workflows: workflows.length,
        active_allowlisted: allowlist.activeWorkflows.length,
      },
      null,
      2,
    ),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
