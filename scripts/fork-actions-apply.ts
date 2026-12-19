#!/usr/bin/env node
/**
 * Plan or verify the fork's GitHub Actions settings, workflow allowlist and
 * repository variables from saved github_read JSON responses (no raw tokens
 * or network calls).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ALLOWLIST_PATH = path.resolve(__dirname, "../infra/fork-actions/allowlist.json");

export interface RepoMetadata {
  full_name?: string;
  private?: boolean;
  allow_merge_commit?: boolean;
  allow_squash_merge?: boolean;
  allow_rebase_merge?: boolean;
}

export interface WorkflowInfo {
  id: number;
  path: string;
  state: string;
}

export interface ActionsPermissions {
  enabled?: boolean;
  allowed_actions?: string;
}

export interface ForkApprovalPolicy {
  approval_policy?: string;
}

export interface ActionsVariable {
  name: string;
  value: string;
}

export interface AllowlistConfig {
  requirePublic: boolean;
  actionsPermissions: {
    enabled: boolean;
    allowed_actions: string;
  };
  forkPrContributorApproval: string;
  /**
   * How a pull request may merge on the fork. Merge commits only keeps an
   * upstream sync's history, so upstream's release tags stay ancestors of
   * fork main; a squash would drop them.
   */
  repoSettings?: {
    allow_merge_commit: boolean;
    allow_squash_merge: boolean;
    allow_rebase_merge: boolean;
  };
  activeWorkflows: string[];
  /** Repository variables the fork's workflows read, by name. */
  variables?: Record<string, string>;
}

export interface ForkSnapshot {
  repo: RepoMetadata;
  permissions: ActionsPermissions;
  approval: ForkApprovalPolicy;
  workflows: WorkflowInfo[];
  /** The fork's repository variables; tracked variables missing here are created. */
  variables?: ActionsVariable[];
}

export interface PlannedWrite {
  method: "PUT" | "POST" | "PATCH";
  path: string;
  body?: unknown;
}

/**
 * Validate that the target repository is a non-upstream public fork.
 */
export function assertSafeTargetRepo(repo: RepoMetadata, requirePublic = true): void {
  const fullName = String(repo?.full_name ?? "");
  if (!fullName || !fullName.includes("/")) {
    throw new Error(`Invalid repository metadata: missing full_name (${fullName}).`);
  }
  const owner = fullName.split("/")[0] ?? "";
  if (owner.toLowerCase() === "infinitary-labs") {
    throw new Error(`Refusing to modify upstream repository ${fullName}.`);
  }
  if (requirePublic && repo.private !== false) {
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

/**
 * Compute the variable writes that make the fork's tracked variables match the
 * allowlist. A variable the allowlist does not name is left as it is, since
 * the fork's owner may keep others of their own.
 */
export function planVariableChanges(variables: ActionsVariable[], allowlist: AllowlistConfig) {
  const create: ActionsVariable[] = [];
  const update: Array<ActionsVariable & { actual: string }> = [];
  const actual = new Map(variables.map((variable) => [variable.name, variable.value]));
  for (const [name, value] of Object.entries(allowlist.variables ?? {})) {
    const current = actual.get(name);
    if (current === undefined) create.push({ name, value });
    else if (current !== value) update.push({ name, value, actual: current });
  }
  return { create, update };
}

/**
 * Verify a fork snapshot against allowlist.json and return any required github_write calls.
 */
export function evaluateForkSnapshot(snapshot: ForkSnapshot, allowlist: AllowlistConfig) {
  assertSafeTargetRepo(snapshot.repo, allowlist.requirePublic);
  const fullName = String(snapshot.repo.full_name);
  const writes: PlannedWrite[] = [];
  const errors: string[] = [];

  if (
    snapshot.permissions.enabled !== allowlist.actionsPermissions.enabled ||
    snapshot.permissions.allowed_actions !== allowlist.actionsPermissions.allowed_actions
  ) {
    writes.push({
      method: "PUT",
      path: `/repos/${fullName}/actions/permissions`,
      body: allowlist.actionsPermissions,
    });
    errors.push(
      `actions/permissions is ${JSON.stringify(snapshot.permissions)}, expected ${JSON.stringify(allowlist.actionsPermissions)}`,
    );
  }

  if (snapshot.approval.approval_policy !== allowlist.forkPrContributorApproval) {
    writes.push({
      method: "PUT",
      path: `/repos/${fullName}/actions/permissions/fork-pr-contributor-approval`,
      body: { approval_policy: allowlist.forkPrContributorApproval },
    });
    errors.push(
      `fork-pr-contributor-approval is ${snapshot.approval.approval_policy}, expected ${allowlist.forkPrContributorApproval}`,
    );
  }

  const wanted = allowlist.repoSettings;
  if (wanted) {
    const wrong = (Object.keys(wanted) as Array<keyof typeof wanted>).filter(
      (key) => snapshot.repo[key] !== wanted[key],
    );
    if (wrong.length > 0) {
      writes.push({ method: "PATCH", path: `/repos/${fullName}`, body: wanted });
      errors.push(
        `merge settings differ in ${wrong.join(", ")}, expected ${JSON.stringify(wanted)}`,
      );
    }
  }

  const wfPlan = planWorkflowChanges(snapshot.workflows, allowlist);
  for (const wf of wfPlan.enable) {
    writes.push({
      method: "PUT",
      path: `/repos/${fullName}/actions/workflows/${wf.id}/enable`,
    });
  }
  for (const wf of wfPlan.disable) {
    writes.push({
      method: "PUT",
      path: `/repos/${fullName}/actions/workflows/${wf.id}/disable`,
    });
  }
  for (const d of wfPlan.drift) {
    errors.push(`${d.path} is ${d.actual}, expected ${d.expected}`);
  }

  const variablePlan = planVariableChanges(snapshot.variables ?? [], allowlist);
  for (const { name, value } of variablePlan.create) {
    writes.push({ method: "POST", path: `/repos/${fullName}/actions/variables`, body: { name, value } });
    errors.push(`variable ${name} is not set, expected ${JSON.stringify(value)}`);
  }
  for (const { name, value, actual } of variablePlan.update) {
    writes.push({ method: "PATCH", path: `/repos/${fullName}/actions/variables/${name}`, body: { name, value } });
    errors.push(`variable ${name} is ${JSON.stringify(actual)}, expected ${JSON.stringify(value)}`);
  }

  return {
    repo: fullName,
    inSync: errors.length === 0,
    errors,
    writes,
    totalWorkflows: snapshot.workflows.length,
    activeAllowlisted: allowlist.activeWorkflows.length,
  };
}

function unwrapBody<T>(raw: unknown): T {
  if (raw && typeof raw === "object" && "body" in raw && (raw as { body?: unknown }).body) {
    return (raw as { body: T }).body;
  }
  return raw as T;
}

function parseArgs(argv: string[]) {
  const args = {
    mode: "verify" as "verify" | "plan",
    allowlist: DEFAULT_ALLOWLIST_PATH,
    repoFile: "",
    permissionsFile: "",
    approvalFile: "",
    workflowsFiles: [] as string[],
    variablesFile: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--plan") args.mode = "plan";
    else if (arg === "--verify") args.mode = "verify";
    else if (arg === "--allowlist" && next) {
      args.allowlist = next;
      i += 1;
    } else if (arg === "--repo-file" && next) {
      args.repoFile = next;
      i += 1;
    } else if (arg === "--permissions-file" && next) {
      args.permissionsFile = next;
      i += 1;
    } else if (arg === "--approval-file" && next) {
      args.approvalFile = next;
      i += 1;
    } else if (arg === "--workflows-file" && next) {
      args.workflowsFiles.push(next);
      i += 1;
    } else if (arg === "--variables-file" && next) {
      args.variablesFile = next;
      i += 1;
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const allowlist = JSON.parse(readFileSync(args.allowlist, "utf8")) as AllowlistConfig;
  const tracksVariables = Object.keys(allowlist.variables ?? {}).length > 0;
  if (
    !args.repoFile ||
    !args.permissionsFile ||
    !args.approvalFile ||
    args.workflowsFiles.length === 0 ||
    (tracksVariables && !args.variablesFile)
  ) {
    throw new Error(
      "Usage: node scripts/fork-actions-apply.ts [--verify|--plan] --repo-file <json> --permissions-file <json> --approval-file <json> --workflows-file <json> [--workflows-file <json> ...] --variables-file <json>",
    );
  }

  const repo = unwrapBody<RepoMetadata>(JSON.parse(readFileSync(args.repoFile, "utf8")));
  const permissions = unwrapBody<ActionsPermissions>(
    JSON.parse(readFileSync(args.permissionsFile, "utf8")),
  );
  const approval = unwrapBody<ForkApprovalPolicy>(
    JSON.parse(readFileSync(args.approvalFile, "utf8")),
  );
  const workflows: WorkflowInfo[] = [];
  for (const wfFile of args.workflowsFiles) {
    const page = unwrapBody<{ workflows?: WorkflowInfo[] }>(
      JSON.parse(readFileSync(wfFile, "utf8")),
    );
    workflows.push(...(page.workflows ?? []));
  }

  const variables = args.variablesFile
    ? (unwrapBody<{ variables?: ActionsVariable[] }>(JSON.parse(readFileSync(args.variablesFile, "utf8")))
        .variables ?? [])
    : [];

  const result = evaluateForkSnapshot({ repo, permissions, approval, workflows, variables }, allowlist);
  console.log(JSON.stringify(result, null, 2));
  if (args.mode === "verify" && !result.inSync) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
