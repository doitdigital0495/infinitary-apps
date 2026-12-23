import { describe, expect, it } from "vitest";
import type { ApiDialect } from "../../../forge/api";
import { type ForgeActionInput, forgeActions } from "./index";

/**
 * INA-437, from the approved plan of INA-426: every path belongs to one named
 * action, and no other name reaches it. Paths are written as each host's own
 * API reference spells them.
 */

type Row = readonly [action: string, call: string, body?: unknown];

const R = "/repos/octo/meterlab";
const GITHUB: readonly Row[] = [
  ["list_repositories", "GET /user/repos?sort=updated&per_page=100"],
  ["get_repository", `GET ${R}`],
  ["get_repository", "GET /repositories/1296269"],
  ["search_repositories", "GET /search/repositories?q=meter"],
  ["list_branches", `GET ${R}/branches`],
  ["get_branch", `GET ${R}/branches/feature/dial`],
  ["list_commits", `GET ${R}/commits?sha=main`],
  ["get_commit", `GET ${R}/commits/main`],
  ["compare_commits", `GET ${R}/compare/main...feature/dial`],
  ["read_file", `GET ${R}/contents/src/meter.ts?ref=main`],
  ["list_files", `GET ${R}/git/trees/main?recursive=1`],
  ["list_tags", `GET ${R}/tags`],
  ["create_repository", "POST /user/repos", { name: "meterbox" }],
  ["update_repository_settings", `PATCH ${R}`, { description: "Reads meters" }],
  ["create_branch", `POST ${R}/git/refs`, { ref: "refs/heads/dial", sha: "a1" }],
  ["update_branch", `PATCH ${R}/git/refs/heads/dial`, { sha: "b2", force: false }],
  ["commit_file", `PUT ${R}/contents/README.md`, { message: "Add", content: "aGk=" }],
  ["commit_file", `POST ${R}/git/trees`, { base_tree: "t", tree: [{ path: "a", sha: "a1" }] }],
  ["delete_file", `DELETE ${R}/contents/README.md`, { message: "Drop", sha: "a1" }],
  ["delete_file", `POST ${R}/git/trees`, { base_tree: "t", tree: [{ path: "a", sha: null }] }],
  ["delete_branch", `DELETE ${R}/git/refs/heads/feature/dial`],
  ["delete_repository", `DELETE ${R}`],
  ["list_issues", `GET ${R}/issues?state=open`],
  ["search_issues", "GET /search/issues?q=is:open"],
  ["get_issue", `GET ${R}/issues/12`],
  ["list_issue_comments", `GET ${R}/issues/12/comments`],
  ["list_labels", `GET ${R}/labels`],
  ["list_milestones", `GET ${R}/milestones`],
  ["create_issue", `POST ${R}/issues`, { title: "Dial sticks" }],
  ["edit_issue", `PATCH ${R}/issues/12`, { title: "Dial sticks at 9" }],
  ["close_issue", `PATCH ${R}/issues/12`, { state: "closed", state_reason: "completed" }],
  // GitHub takes POST where its reference says PATCH.
  ["close_issue", `POST ${R}/issues/12`, { state: "closed" }],
  ["reopen_issue", `PATCH ${R}/issues/12`, { state: "open" }],
  ["add_issue_labels", `POST ${R}/issues/12/labels`, { labels: ["bug"] }],
  ["remove_issue_label", `DELETE ${R}/issues/12/labels/bug`],
  ["assign_issue", `POST ${R}/issues/12/assignees`, { assignees: ["mona"] }],
  ["assign_issue", `PATCH ${R}/issues/12`, { assignees: ["mona"] }],
  ["create_label", `POST ${R}/labels`, { name: "bug" }],
  ["create_milestone", `POST ${R}/milestones`, { title: "1.0" }],
  ["edit_comment", `PATCH ${R}/issues/comments/7`, { body: "Fixed" }],
  ["comment_on_issue", `POST ${R}/issues/12/comments`, { body: "Seen" }],
  ["delete_comment", `DELETE ${R}/pulls/comments/7`],
  ["list_pull_requests", `GET ${R}/pulls`],
  ["get_pull_request", `GET ${R}/pulls/5`],
  ["get_pull_request", `GET ${R}/pulls/5/merge`],
  ["list_pull_request_files", `GET ${R}/pulls/5/files`],
  ["list_reviews", `GET ${R}/pulls/5/reviews`],
  ["list_review_comments", `GET ${R}/pulls/5/comments`],
  ["list_checks", `GET ${R}/commits/feature/dial/check-runs`],
  ["create_pull_request", `POST ${R}/pulls`, { title: "Dial", head: "dial", base: "main" }],
  ["edit_pull_request", `PATCH ${R}/pulls/5`, { title: "Dial" }],
  ["request_reviewers", `POST ${R}/pulls/5/requested_reviewers`, { reviewers: ["mona"] }],
  ["submit_review", `POST ${R}/pulls/5/reviews`, { event: "APPROVE" }],
  ["reply_to_review_comment", `POST ${R}/pulls/5/comments/9/replies`, { body: "Done" }],
  ["list_workflows", `GET ${R}/actions/workflows`],
  ["list_workflow_runs", `GET ${R}/actions/runs?branch=main`],
  ["get_workflow_run", `GET ${R}/actions/runs/30433642`],
  ["list_run_jobs", `GET ${R}/actions/runs/30433642/jobs`],
  ["list_run_artifacts", `GET ${R}/actions/runs/30433642/artifacts`],
  ["start_workflow", `POST ${R}/actions/workflows/build.yml/dispatches`, { ref: "main" }],
  ["rerun_workflow", `POST ${R}/actions/runs/30433642/rerun-failed-jobs`],
  ["cancel_workflow_run", `POST ${R}/actions/runs/30433642/cancel`],
  ["enable_workflow", `PUT ${R}/actions/workflows/build.yml/enable`],
  ["disable_workflow", `PUT ${R}/actions/workflows/build.yml/disable`],
  ["delete_workflow_run", `DELETE ${R}/actions/runs/30433642`],
  ["list_releases", `GET ${R}/releases`],
  ["get_release", `GET ${R}/releases/latest`],
  ["create_release", `POST ${R}/releases`, { tag_name: "v1", draft: true }],
  ["edit_release", `PATCH ${R}/releases/1`, { name: "One" }],
  ["publish_release", `PATCH ${R}/releases/1`, { draft: false }],
  // Without draft, GitHub publishes it at once.
  ["publish_release", `POST ${R}/releases`, { tag_name: "v1" }],
  ["delete_release", `DELETE ${R}/releases/1`],
  ["get_me", "GET /user"],
  ["list_notifications", "GET /notifications"],
  ["list_organizations", "GET /user/orgs"],
  ["list_teams", "GET /orgs/octo/teams"],
  ["list_actions_variables", `GET ${R}/actions/variables`],
  ["list_actions_variables", `GET ${R}/environments/live/variables/HOST`],
  ["list_actions_secret_names", "GET /orgs/octo/actions/secrets"],
  ["list_webhooks", `GET ${R}/hooks`],
  ["list_rulesets", `GET ${R}/branches/main/protection`],
  ["list_collaborators", `GET ${R}/collaborators`],
  ["list_security_alerts", `GET ${R}/secret-scanning/alerts/3`],
  ["mark_notifications_read", "PUT /notifications", { read: true }],
  ["set_actions_variable", `PATCH ${R}/actions/variables/HOST`, { value: "a" }],
  ["change_rulesets", `DELETE ${R}/branches/main/protection`],
  ["change_collaborators", `PUT ${R}/collaborators/mona`, { permission: "push" }],
  ["other_read", `GET ${R}/deployments`],
  ["other_change", `POST ${R}/git/refs`, { ref: "refs/tags/v1", sha: "a1" }],
  ["other_change", "PUT /user/starred/octo/meterlab"],
  ["other_delete", `DELETE ${R}/labels/bug`],
  ["other_delete", `DELETE ${R}/actions/variables/HOST`],
  ["other_delete", `POST ${R}/transfer`, { new_owner: "mona" }],
];

const P = "/projects/octo%2Fmeterlab";
const GITLAB: readonly Row[] = [
  ["list_projects", "GET /projects?membership=true"],
  ["get_project", `GET ${P}`],
  ["search_projects", "GET /projects?search=meter"],
  ["search_projects", "GET /search?scope=projects&search=meter"],
  ["list_branches", `GET ${P}/repository/branches`],
  ["get_branch", `GET ${P}/repository/branches/feature%2Fdial`],
  ["list_commits", `GET ${P}/repository/commits?ref_name=main`],
  ["get_commit", `GET ${P}/repository/commits/main`],
  ["get_commit", `GET ${P}/repository/commits/feature%2Fdial`],
  ["get_commit", `GET ${P}/repository/commits/feature%2Fdial/diff`],
  ["compare_commits", `GET ${P}/repository/compare?from=main&to=dial`],
  ["read_file", `GET ${P}/repository/files/src%2Fmeter.ts?ref=main`],
  ["list_files", `GET ${P}/repository/tree?recursive=true`],
  ["list_tags", `GET ${P}/repository/tags`],
  ["create_project", "POST /projects", { name: "meterbox" }],
  ["update_project_settings", `PUT ${P}`, { description: "Reads meters" }],
  ["create_branch", `POST ${P}/repository/branches`, { branch: "dial", ref: "main" }],
  [
    "commit_files",
    `POST ${P}/repository/commits`,
    { branch: "dial", actions: [{ action: "create", file_path: "a", content: "x" }] },
  ],
  ["commit_files", `PUT ${P}/repository/files/a`, { branch: "dial", content: "x" }],
  // GitLab takes a branch's name where it takes a commit, its slash escaped.
  [
    "commit_files",
    `POST ${P}/repository/commits/feature%2Fdial/cherry_pick`,
    { branch: "readings" },
  ],
  ["commit_files", `POST ${P}/repository/commits/feature%2Fdial/revert`, { branch: "readings" }],
  ["delete_file", `DELETE ${P}/repository/files/a?branch=dial`],
  [
    "delete_file",
    `POST ${P}/repository/commits`,
    { branch: "dial", actions: [{ action: "delete", file_path: "a" }] },
  ],
  ["delete_branch", `DELETE ${P}/repository/branches/dial`],
  ["delete_branch", `DELETE ${P}/repository/merged_branches`],
  ["delete_project", `DELETE ${P}`],
  ["list_issues", `GET ${P}/issues?state=opened`],
  ["search_issues", `GET ${P}/issues?search=dial`],
  ["get_issue", `GET ${P}/issues/12`],
  ["list_issue_notes", `GET ${P}/issues/12/notes`],
  ["list_labels", `GET ${P}/labels`],
  ["list_milestones", `GET ${P}/milestones`],
  ["create_issue", `POST ${P}/issues`, { title: "Dial sticks" }],
  ["edit_issue", `PUT ${P}/issues/12`, { title: "Dial sticks at 9" }],
  ["close_issue", `PUT ${P}/issues/12`, { state_event: "close" }],
  // GitLab reads a change's fields from the query too.
  ["close_issue", `PUT ${P}/issues/12?state_event=close`],
  ["reopen_issue", `PUT ${P}/issues/12`, { state_event: "reopen" }],
  ["add_issue_labels", `PUT ${P}/issues/12`, { add_labels: "bug" }],
  ["remove_issue_label", `PUT ${P}/issues/12`, { remove_labels: "bug" }],
  ["assign_issue", `PUT ${P}/issues/12?assignee_ids[]=4`],
  ["create_label", `POST ${P}/labels`, { name: "bug", color: "#f00" }],
  ["create_milestone", `POST ${P}/milestones`, { title: "1.0" }],
  ["edit_note", `PUT ${P}/merge_requests/5/notes/7`, { body: "Fixed" }],
  ["comment_on_issue", `POST ${P}/issues/12/notes`, { body: "Seen" }],
  ["delete_note", `DELETE ${P}/issues/12/notes/7`],
  ["list_merge_requests", `GET ${P}/merge_requests`],
  ["list_merge_requests", `GET ${P}/repository/commits/feature%2Fdial/merge_requests`],
  ["get_merge_request", `GET ${P}/merge_requests/5`],
  ["list_merge_request_changes", `GET ${P}/merge_requests/5/diffs`],
  ["list_merge_request_discussions", `GET ${P}/merge_requests/5/discussions`],
  ["list_merge_request_approvals", `GET ${P}/merge_requests/5/approvals`],
  ["list_merge_request_pipelines", `GET ${P}/merge_requests/5/pipelines`],
  ["create_merge_request", `POST ${P}/merge_requests`, { title: "Dial" }],
  ["edit_merge_request", `PUT ${P}/merge_requests/5`, { title: "Dial" }],
  ["resolve_discussion", `PUT ${P}/merge_requests/5/discussions/d1`, { resolved: true }],
  ["request_reviewers", `PUT ${P}/merge_requests/5`, { reviewer_ids: [4] }],
  ["approve_merge_request", `POST ${P}/merge_requests/5/approve`],
  ["comment_on_merge_request", `POST ${P}/merge_requests/5/notes`, { body: "Seen" }],
  ["reply_to_discussion", `POST ${P}/merge_requests/5/discussions/d1/notes`, { body: "Done" }],
  ["list_pipelines", `GET ${P}/pipelines`],
  ["get_pipeline", `GET ${P}/pipelines/46`],
  ["list_pipeline_jobs", `GET ${P}/pipelines/46/jobs`],
  ["list_pipeline_schedules", `GET ${P}/pipeline_schedules`],
  ["start_pipeline", `POST ${P}/pipeline`, { ref: "main" }],
  ["retry_pipeline", `POST ${P}/pipelines/46/retry`],
  ["cancel_pipeline", `POST ${P}/pipelines/46/cancel`],
  ["retry_job", `POST ${P}/jobs/8/retry`],
  ["start_manual_job", `POST ${P}/jobs/8/play`],
  ["delete_pipeline", `DELETE ${P}/pipelines/46`],
  ["list_releases", `GET ${P}/releases`],
  ["get_release", `GET ${P}/releases/v1`],
  ["create_release", `POST ${P}/releases`, { tag_name: "v1" }],
  ["edit_release", `PUT ${P}/releases/v1`, { name: "One" }],
  ["delete_release", `DELETE ${P}/releases/v1`],
  ["get_me", "GET /user"],
  ["list_todos", "GET /todos"],
  ["list_groups", "GET /groups"],
  ["list_groups", "GET /namespaces/octo%2Fmeters"],
  ["list_variable_names", `GET ${P}/variables`],
  ["list_variable_names", "GET /groups/octo/variables/HOST"],
  ["list_webhooks", `GET ${P}/hooks`],
  ["list_protected_branches", `GET ${P}/protected_branches`],
  ["list_members", `GET ${P}/members/all`],
  ["mark_todo_done", "POST /todos/130/mark_as_done"],
  ["set_variable", `PUT ${P}/variables/HOST`, { value: "a" }],
  ["change_protected_branches", `DELETE ${P}/protected_branches/main`],
  ["change_members", `POST ${P}/members`, { user_id: 4, access_level: 30 }],
  ["other_read", `GET ${P}/wikis`],
  ["other_change", `POST ${P}/star`],
  ["other_delete", `DELETE ${P}/variables/HOST`],
  ["other_delete", `PUT ${P}/transfer`, { namespace: "mona" }],
];

const B = "/repositories/octo/meterlab";
const BITBUCKET: readonly Row[] = [
  ["list_repositories", "GET /repositories/octo?role=member"],
  ["get_repository", `GET ${B}`],
  ["search_repositories", "GET /repositories/octo?q=name~%22meter%22"],
  ["list_branches", `GET ${B}/refs/branches`],
  ["get_branch", `GET ${B}/refs/branches/feature/dial`],
  ["list_commits", `GET ${B}/commits/main`],
  ["get_commit", `GET ${B}/commit/a1`],
  ["compare_commits", `GET ${B}/diff/dial..main`],
  ["read_file", `GET ${B}/src/main/src/meter.ts`],
  ["list_files", `GET ${B}/src/main/src/`],
  ["list_tags", `GET ${B}/refs/tags`],
  ["create_repository", "POST /repositories/octo/meterbox", { scm: "git" }],
  ["update_repository_settings", `PUT ${B}`, { description: "Reads meters" }],
  ["create_branch", `POST ${B}/refs/branches`, { name: "dial", target: { hash: "a1" } }],
  ["commit_files", `POST ${B}/src`, { message: "Add", branch: "dial", "/a.md": "x" }],
  ["delete_branch", `DELETE ${B}/refs/branches/dial`],
  ["delete_repository", `DELETE ${B}`],
  ["list_issues", `GET ${B}/issues`],
  ["get_issue", `GET ${B}/issues/12`],
  ["list_issue_comments", `GET ${B}/issues/12/comments`],
  ["create_issue", `POST ${B}/issues`, { title: "Dial sticks" }],
  ["edit_issue", `PUT ${B}/issues/12`, { state: "resolved" }],
  ["comment_on_issue", `POST ${B}/issues/12/comments`, { content: { raw: "Seen" } }],
  ["list_pull_requests", `GET ${B}/pullrequests`],
  ["get_pull_request", `GET ${B}/pullrequests/5`],
  ["list_pull_request_files", `GET ${B}/pullrequests/5/diffstat`],
  ["list_pull_request_comments", `GET ${B}/pullrequests/5/comments`],
  ["list_build_statuses", `GET ${B}/commit/a1/statuses`],
  ["create_pull_request", `POST ${B}/pullrequests`, { title: "Dial" }],
  ["edit_pull_request", `PUT ${B}/pullrequests/5`, { title: "Dial" }],
  ["decline_pull_request", `POST ${B}/pullrequests/5/decline`],
  ["request_reviewers", `PUT ${B}/pullrequests/5`, { reviewers: [{ uuid: "{4}" }] }],
  ["approve_pull_request", `POST ${B}/pullrequests/5/approve`],
  ["request_changes", `POST ${B}/pullrequests/5/request-changes`],
  ["comment_on_pull_request", `POST ${B}/pullrequests/5/comments`, { content: { raw: "Seen" } }],
  [
    "reply_to_comment",
    `POST ${B}/pullrequests/5/comments`,
    { content: { raw: "Done" }, parent: { id: 7 } },
  ],
  ["delete_comment", `DELETE ${B}/pullrequests/5/comments/7`],
  ["list_pipelines", `GET ${B}/pipelines`],
  ["get_pipeline", `GET ${B}/pipelines/{46}`],
  ["list_pipeline_steps", `GET ${B}/pipelines/{46}/steps`],
  ["start_pipeline", `POST ${B}/pipelines`, { target: { ref_name: "main" } }],
  ["stop_pipeline", `POST ${B}/pipelines/{46}/stopPipeline`],
  ["list_downloads", `GET ${B}/downloads`],
  ["upload_download", `POST ${B}/downloads`],
  ["delete_download", `DELETE ${B}/downloads/meter.zip`],
  ["get_me", "GET /user"],
  ["list_workspaces", "GET /workspaces"],
  ["list_webhooks", `GET ${B}/hooks`],
  ["list_variable_names", `GET ${B}/pipelines_config/variables`],
  ["list_branch_restrictions", `GET ${B}/branch-restrictions`],
  ["set_variable", `POST ${B}/pipelines_config/variables`, { key: "HOST", value: "a" }],
  ["change_branch_restrictions", `DELETE ${B}/branch-restrictions/3`],
  ["other_read", `GET ${B}/watchers`],
  ["other_change", `POST ${B}/refs/tags`, { name: "v1", target: { hash: "a1" } }],
  ["other_delete", `DELETE ${B}/refs/tags/v1`],
  // A path listed without content is a file taken out.
  ["other_delete", `POST ${B}/src`, { message: "Drop", branch: "dial", files: "/a.md" }],
];

const D = "/rest/api/latest/projects/OCTO/repos/meterlab";
const DATA_CENTER: readonly Row[] = [
  ["list_repositories", "GET /rest/api/latest/repos?permission=REPO_WRITE"],
  ["get_repository", "GET /rest/api/1.0/projects/OCTO/repos/meterlab"],
  ["get_repository", "GET /rest/api/latest/users/mona/repos/meterlab"],
  ["search_repositories", "GET /rest/api/latest/repos?name=meter"],
  ["list_branches", `GET ${D}/branches`],
  ["get_branch", `GET ${D}/branches/default`],
  ["list_commits", `GET ${D}/commits`],
  ["get_commit", `GET ${D}/commits/a1`],
  ["compare_commits", `GET ${D}/compare/commits?from=dial&to=main`],
  ["read_file", `GET ${D}/browse/src/meter.ts?at=main`],
  ["list_files", `GET ${D}/files`],
  ["list_tags", `GET ${D}/tags`],
  ["create_repository", "POST /rest/api/latest/projects/OCTO/repos", { name: "meterbox" }],
  ["update_repository_settings", `PUT ${D}`, { description: "Reads meters" }],
  ["create_branch", `POST ${D}/branches`, { name: "dial", startPoint: "main" }],
  ["commit_files", `PUT ${D}/browse/a.md`, { content: "x", message: "Add", branch: "dial" }],
  [
    "delete_branch",
    "DELETE /rest/branch-utils/latest/projects/OCTO/repos/meterlab/branches",
    { name: "refs/heads/dial" },
  ],
  ["delete_repository", `DELETE ${D}`],
  ["list_pull_requests", `GET ${D}/pull-requests`],
  ["get_pull_request", `GET ${D}/pull-requests/5`],
  ["list_pull_request_files", `GET ${D}/pull-requests/5/changes`],
  ["list_pull_request_comments", `GET ${D}/pull-requests/5/activities`],
  ["list_build_statuses", "GET /rest/build-status/latest/commits/a1"],
  ["create_pull_request", `POST ${D}/pull-requests`, { title: "Dial" }],
  ["decline_pull_request", `POST ${D}/pull-requests/5/decline`, { version: 1 }],
  ["request_reviewers", `POST ${D}/pull-requests/5/participants`, { role: "REVIEWER" }],
  ["approve_pull_request", `PUT ${D}/pull-requests/5/participants/mona`, { status: "APPROVED" }],
  ["request_changes", `PUT ${D}/pull-requests/5/participants/mona`, { status: "NEEDS_WORK" }],
  ["comment_on_pull_request", `POST ${D}/pull-requests/5/comments`, { text: "Seen" }],
  ["reply_to_comment", `POST ${D}/pull-requests/5/comments`, { text: "Done", parent: { id: 7 } }],
  ["delete_comment", `DELETE ${D}/pull-requests/5/comments/7?version=1`],
  ["get_me", "GET /rest/api/latest/users/mona"],
  ["list_workspaces", "GET /rest/api/latest/projects"],
  ["list_webhooks", `GET ${D}/webhooks`],
  [
    "list_branch_restrictions",
    "GET /rest/branch-permissions/2.0/projects/OCTO/repos/meterlab/restrictions",
  ],
  [
    "change_branch_restrictions",
    "DELETE /rest/branch-permissions/2.0/projects/OCTO/repos/meterlab/restrictions/3",
  ],
  ["other_read", "GET /rest/api/latest/application-properties"],
  ["other_change", `POST ${D}/tags`, { name: "v1", startPoint: "main" }],
  ["other_delete", `DELETE ${D}/webhooks/3`],
];

const TABLES: Record<ApiDialect, readonly Row[]> = {
  github: GITHUB,
  gitlab: GITLAB,
  bitbucket: BITBUCKET,
  "bitbucket-data-center": DATA_CENTER,
};
const DIALECTS = Object.keys(TABLES) as ApiDialect[];
const ROWS = DIALECTS.flatMap((dialect) =>
  TABLES[dialect].map(([action, call, body]) => ({
    dialect,
    action,
    call,
    ...callOf(call, body),
  })),
);

function callOf(call: string, body?: unknown) {
  const [method = "", path = ""] = call.split(" ");
  return { method, path, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
}

const specOf = (dialect: ApiDialect, name: string) => {
  const spec = forgeActions(dialect).actions.find((action) => action.name === name);
  if (!spec) throw new Error(`${dialect} has no ${name}`);
  return spec;
};

/** What one action makes of a call: the call it would send, or its words when it refuses. */
function through(dialect: ApiDialect, name: string, call: object): ForgeActionInput | string {
  const parsed = specOf(dialect, name).input.safeParse(call);
  return parsed.success
    ? (parsed.data as ForgeActionInput)
    : parsed.error.issues.map((issue) => issue.message).join(" ");
}

describe("the named actions of a forge", () => {
  it("are the approved plan's, by group", () => {
    const groups = (dialect: ApiDialect) => {
      const counts: Record<string, number> = {};
      for (const { groupId } of forgeActions(dialect).actions)
        counts[groupId] = (counts[groupId] ?? 0) + 1;
      return counts;
    };
    expect(groups("github")).toEqual({
      code: 11,
      code_changes: 8,
      issues: 18,
      pull_requests: 11,
      actions: 11,
      releases: 6,
      account: 14,
      other: 3,
    });
    expect(groups("gitlab")).toEqual({
      code: 11,
      code_changes: 7,
      issues: 18,
      merge_requests: 13,
      pipelines: 10,
      releases: 5,
      account: 11,
      other: 3,
    });
    expect(groups("bitbucket")).toEqual({
      code: 11,
      code_changes: 6,
      issues: 6,
      pull_requests: 14,
      pipelines: 5,
      downloads: 3,
      account: 7,
      other: 3,
    });
    expect(groups("bitbucket-data-center")).toEqual({
      code: 11,
      code_changes: 6,
      pull_requests: 14,
      account: 5,
      other: 3,
    });
  });

  it.each(DIALECTS)("each have a path in this table on %s", (dialect) => {
    const named = new Set(TABLES[dialect].map(([action]) => action));
    // A server's edit of a pull request names every field, so its rows are the shared edit's own test.
    if (dialect === "bitbucket-data-center") named.add("edit_pull_request");
    expect([...named].sort()).toEqual(
      forgeActions(dialect)
        .actions.map(({ name }) => name)
        .sort(),
    );
  });

  it.each(ROWS)("$dialect $call is $action", ({ dialect, action, method, path, body }) => {
    const call = { method, path, ...(body === undefined ? {} : { body }) };
    expect(forgeActions(dialect).sorter.sort(call)).toEqual({ action });
    if (action === "upload_download") return;
    const sent = through(dialect, action, call);
    expect(sent).toMatchObject({ method, path });
    if (typeof sent === "object" && body !== undefined)
      expect(JSON.parse(sent.body ?? "")).toMatchObject(JSON.parse(body));
  });

  it.each(ROWS.filter(({ action }) => !action.startsWith("other_")))(
    "$dialect $call goes as $action only: no other_* action takes it",
    ({ dialect, action, method, path, body }) => {
      const call = { path, ...(body === undefined ? {} : { body }) };
      const others = method === "GET" ? ["other_read"] : ["other_change", "other_delete"];
      for (const other of others)
        expect(through(dialect, other, { ...call, method })).toContain(
          `is ${action}, not ${other}. Call ${action} for it.`,
        );
    },
  );

  it.each(ROWS)("$dialect $call under its old name is $action", (row) => {
    const { dialect, action, method, path, body } = row;
    const old = method === "GET" ? "read" : "write";
    const split = forgeActions(dialect).splits.find(({ name }) => name === old);
    expect(split?.covers).toContain(action);
    expect(split?.resolve({ method, path, ...(body === undefined ? {} : { body }) })).toMatchObject(
      { action },
    );
  });
});

describe("a path spelled another way", () => {
  it.each([
    ["github", "DELETE", "/REPOS/octo/meterlab", "delete_repository"],
    ["github", "DELETE", "/repos/octo/meterlab/", "delete_repository"],
    ["github", "DELETE", "/repos/octo/meterlab/git/refs/heads%2Fdial", "delete_branch"],
    ["gitlab", "DELETE", "/projects/7", "delete_project"],
    ["gitlab", "DELETE", "/projects/7.json", "delete_project"],
    ["bitbucket", "DELETE", "/repositories/octo/%6Deterlab", "delete_repository"],
    [
      "bitbucket-data-center",
      "DELETE",
      "/rest/api/1.0/users/mona/repos/meterlab",
      "delete_repository",
    ],
  ] as const)("%s %s %s is still %s", (dialect, method, path, action) => {
    const said = through(dialect, "other_delete", { method, path });
    // Either the sorter names the owner, or the path is refused whole; neither sends it.
    expect(typeof said).toBe("string");
    const meaning = forgeActions(dialect).sorter.sort({ method, path });
    expect("refused" in meaning || meaning.action === action).toBe(true);
  });

  it("is refused where a change names a repository by its number, or a server path holds a ;", () => {
    expect(through("github", "other_change", { method: "PATCH", path: "/repositories/7" })).toBe(
      "Name the repository as /repos/{owner}/{repo} in a change.",
    );
    expect(
      through("bitbucket-data-center", "other_delete", {
        path: "/rest/api/latest/projects/OCTO;x/repos/meterlab",
      }),
    ).toContain("The path holds a ;");
  });
});

describe("one request that would do two actions' work", () => {
  it.each([
    [
      "github",
      "edit_issue",
      "PATCH /repos/octo/meterlab/issues/1",
      { title: "a", state: "closed" },
    ],
    [
      "github",
      "commit_file",
      "POST /repos/octo/meterlab/git/trees",
      {
        base_tree: "t",
        tree: [
          { path: "a", sha: "a1" },
          { path: "b", sha: null },
        ],
      },
    ],
    [
      "github",
      "edit_release",
      "PATCH /repos/octo/meterlab/releases/1",
      { name: "a", draft: false },
    ],
    ["gitlab", "edit_issue", "PUT /projects/7/issues/1", { title: "a", state_event: "close" }],
    [
      "gitlab",
      "commit_files",
      "POST /projects/7/repository/commits",
      { actions: [{ action: "create" }, { action: "delete" }] },
    ],
    [
      "bitbucket",
      "commit_files",
      "POST /repositories/octo/meterlab/src",
      { "/a": "x", files: ["/a", "/b"] },
    ],
  ] as const)("%s %s refuses %s with both", (dialect, action, call, body) => {
    expect(through(dialect, action, callOf(call, body))).toContain(
      "This one request is the work of",
    );
  });

  it.each(["state_event=close", "state_event[]=close"])(
    "is seen where a GitLab query says %s",
    (query) => {
      expect(
        through("gitlab", "edit_issue", callOf(`PUT /projects/7/issues/1?${query}`)),
      ).toContain("is close_issue, not edit_issue");
    },
  );

  // GitLab reads these four as a /merge, a close, a commit to main and a default-branch move.
  // The last gives it one field in two shapes.
  it.each([
    [
      "comment_on_merge_request",
      "POST /projects/7/merge_requests/5/notes?body=%2Fmerge&body[=hi",
      undefined,
      "Write body[ in the path as a plain field name",
    ],
    [
      "reopen_issue",
      "PUT /projects/7/issues/1?state_event=close&state_event[=reopen",
      undefined,
      "Write state_event[ in the path as a plain field name",
    ],
    [
      "commit_files",
      "POST /projects/7/repository/commits?branch=dial&[branch]=main",
      { commit_message: "Add", actions: [{ action: "create", file_path: "a", content: "x" }] },
      "Write [branch] in the path as a plain field name",
    ],
    [
      "update_project_settings",
      "PUT /projects/7?[default_branch]=dial",
      undefined,
      "Write [default_branch] in the path as a plain field name",
    ],
    [
      "comment_on_merge_request",
      "POST /projects/7/merge_requests/5/notes?body=%2Fmerge&body[]=hi",
      undefined,
      "body is in the path both with and without brackets",
    ],
  ] as const)(
    "%s cannot hide a field behind another spelling in %s",
    (action, call, body, words) => {
      expect(through("gitlab", action, callOf(call, body))).toContain(words);
    },
  );

  it.each([
    [
      "gitlab",
      "commit_files",
      "POST /projects/7/repository/commits",
      { actions: [{ action: "delete" }], "actions[]": [{ action: "create" }] },
      "Write actions[] as actions",
    ],
    [
      "github",
      "commit_file",
      `POST ${R}/git/trees`,
      { base_tree: "t", tree: [{ path: "a", sha: null }], "tree[]": [{ path: "b", sha: "b1" }] },
      "Write tree[] as tree",
    ],
    [
      "gitlab",
      "reopen_issue",
      "PUT /projects/7/issues/1",
      { state_event: "close", "state_event[]": "reopen" },
      "Write state_event[] as state_event",
    ],
  ] as const)(
    "%s %s cannot hide a field behind its bracketed name",
    (dialect, action, call, body, words) => {
      expect(through(dialect, action, callOf(call, body))).toContain(words);
    },
  );

  it("refuses a whole label list, a field given twice and a GitLab quick action", () => {
    expect(
      through(
        "github",
        "edit_issue",
        callOf("PATCH /repos/octo/meterlab/issues/1", { labels: [] }),
      ),
    ).toContain("Use add_issue_labels");
    expect(
      through("gitlab", "edit_issue", callOf("PUT /projects/7/issues/1?title=a", { title: "b" })),
    ).toBe("title is in both the path and body. Give it once.");
    expect(
      through(
        "gitlab",
        "comment_on_merge_request",
        callOf("POST /projects/7/merge_requests/5/notes", { body: "Good\n/merge" }),
      ),
    ).toContain("starts with /merge as a command");
  });
});

describe("a merge or a default-branch move", () => {
  it.each([
    ["github", "PUT /repos/octo/meterlab/pulls/5/merge"],
    ["github", "POST /repos/octo/meterlab/merges"],
    ["github", 'PATCH /repos/octo/meterlab {"default_branch":"dial"}'],
    ["gitlab", "PUT /projects/7/merge_requests/5/merge"],
    ["gitlab", "PUT /projects/7/merge_requests/5/merge.json"],
    ["gitlab", 'PUT /projects/7 {"default_branch":"dial"}'],
    ["gitlab", "PUT /projects/7?default_branch=dial"],
    ["gitlab", "PUT /projects/7?default_branch[]=dial"],
    ["bitbucket", "POST /repositories/octo/meterlab/pullrequests/5/merge"],
    ["bitbucket", 'PUT /repositories/octo/meterlab {"mainbranch":{"name":"dial"}}'],
    [
      "bitbucket-data-center",
      "POST /rest/api/latest/projects/OCTO/repos/meterlab/pull-requests/5/merge",
    ],
    ["bitbucket-data-center", "PUT /rest/api/latest/projects/OCTO/repos/meterlab/default-branch"],
  ] as const)("%s %s goes as no action", (dialect, line) => {
    const [method, path, body] = line.split(" ");
    const call = { method, path, ...(body === undefined ? {} : { body }) };
    for (const { name, effect } of forgeActions(dialect).actions)
      if (effect !== "reads") expect(typeof through(dialect, name, call)).toBe("string");
    expect(through(dialect, "other_change", call)).toContain("merge card");
  });
});

describe("what a call may leave out", () => {
  it("takes the method where the path has one, and asks where it has more", () => {
    expect(through("github", "get_me", { path: "/user" })).toEqual({
      method: "GET",
      path: "/user",
    });
    expect(
      through("github", "create_issue", { path: `${R}/issues`, body: '{"title":"a"}' }),
    ).toMatchObject({ method: "POST" });
    expect(through("github", "assign_issue", { path: `${R}/issues/1/assignees` })).toBe(
      "Name the method: DELETE or POST.",
    );
    expect(through("github", "other_change", { path: "/user/starred/octo/meterlab" })).toBe(
      "Name the method: POST, PATCH or PUT.",
    );
    expect(through("github", "other_delete", { path: `${R}/labels/bug` })).toMatchObject({
      method: "DELETE",
    });
  });

  it("fills in what the action's own name says, once", () => {
    const filled = through("github", "close_issue", { path: `${R}/issues/1` });
    expect(filled).toEqual({
      method: "PATCH",
      path: `${R}/issues/1`,
      body: '{"state":"closed"}',
    });
    // A kept ask is checked again when it is sent.
    expect(through("github", "close_issue", filled as ForgeActionInput)).toEqual(filled);
    expect(
      through("github", "create_release", { path: `${R}/releases`, body: '{"tag_name":"v1"}' }),
    ).toMatchObject({ body: '{"tag_name":"v1","draft":true}' });
    expect(
      through("gitlab", "close_issue", { path: "/projects/7/issues/1?state_event=close" }),
    ).toEqual({ method: "PUT", path: "/projects/7/issues/1?state_event=close" });
  });

  it("keeps a repeated field's last value only, which is the one the host is sent", () => {
    expect(
      through("github", "edit_issue", {
        path: `${R}/issues/1`,
        body: '{"state":"closed","title":"a","state":"open"}',
      }),
    ).toContain("This one request is the work of");
    expect(
      through("github", "add_issue_labels", {
        path: `${R}/issues/1/labels`,
        body: '{"labels":["a"],"labels":["b"]}',
      }),
    ).toMatchObject({ body: '{"labels":["b"]}' });
  });

  it("refuses an action asked with another's state", () => {
    expect(
      through("github", "close_issue", { path: `${R}/issues/1`, body: '{"state":"open"}' }),
    ).toContain("is reopen_issue, not close_issue");
  });
});
