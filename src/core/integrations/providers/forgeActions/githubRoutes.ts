import { byFields, type Decide, type ForgeRoutes, merges, mixed, settingsKeeping } from "./routes";

const R = "/repos/{owner}/{repo}";
const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : value);

// i18n-exempt: words served to the crew, which stay English
const WHOLE_LABELS = {
  refused:
    "Setting the whole label list adds and removes at once. Use add_issue_labels to add labels and remove_issue_label to remove one.",
};

/**
 * A tree entry with a null `sha` takes that file out of the commit, and a tree
 * without `base_tree` takes out every file it does not list. GitHub reads both
 * from the body only.
 */
const treeAction: Decide = (fields, { inQuery }) => {
  const base = fields.get("base_tree");
  if (typeof base !== "string" || base === "" || inQuery.has("base_tree"))
    return {
      // i18n-exempt: words served to the crew, which stay English
      refused:
        "Send base_tree in the body, the tree of the commit you build on: without it the commit loses every file the tree does not list. Nothing was sent.",
    };
  const tree = fields.get("tree");
  const entries = Array.isArray(tree) ? tree : [];
  const removed = entries.filter(
    (entry) =>
      entry !== null &&
      typeof entry === "object" &&
      "sha" in entry &&
      (entry as { sha: unknown }).sha === null,
  ).length;
  if (removed === 0) return { action: "commit_file" };
  return removed === entries.length
    ? { action: "delete_file" }
    : mixed(["commit_file", "delete_file"]);
};

/** Every place GitHub keeps variables or secrets' names, `kind` being either word. */
const kept = (kind: "variables" | "secrets") => [
  `/repos/{owner}/{repo}/actions/${kind}`,
  `/repos/{owner}/{repo}/environments/{environment}/${kind}`,
  `/repos/{owner}/{repo}/agents/${kind}`,
  `/orgs/{org}/actions/${kind}`,
  `/orgs/{org}/agents/${kind}`,
];
const SECRETS = [
  ...kept("secrets"),
  `${R}/dependabot/secrets`,
  `${R}/codespaces/secrets`,
  "/orgs/{org}/dependabot/secrets",
  "/orgs/{org}/codespaces/secrets",
  "/user/codespaces/secrets",
];

/** GitHub's routes, which a GitHub Enterprise Server shares (docs/integrations.md, "GitHub"). */
// i18n-exempt: a host's REST routes, and refusals served to the crew
export const GITHUB_ROUTES: ForgeRoutes = {
  own: {
    list_repositories: [
      "GET /user/repos",
      "GET /users/{user}/repos",
      "GET /orgs/{org}/repos",
      "GET /repositories",
    ],
    get_repository: [`GET ${R}`, `GET ${R}/topics`, `GET ${R}/languages`],
    search_repositories: ["GET /search/repositories"],
    list_branches: [
      `GET ${R}/branches`,
      `GET ${R}/git/refs`,
      `GET ${R}/git/matching-refs/heads`,
      `GET ${R}/git/matching-refs/heads/{prefix...}`,
      `GET ${R}/commits/{sha}/branches-where-head`,
    ],
    get_branch: [
      `GET ${R}/branches/{branch...}`,
      `GET ${R}/git/ref/heads/{branch...}`,
      `GET ${R}/git/refs/heads/{branch...}`,
    ],
    list_commits: [`GET ${R}/commits`, "GET /search/commits"],
    get_commit: [`GET ${R}/commits/{ref...}`, `GET ${R}/git/commits/{sha}`],
    compare_commits: [`GET ${R}/compare/{base...head...}`],
    read_file: [
      `GET ${R}/contents/{path...}`,
      `GET ${R}/readme`,
      `GET ${R}/readme/{folder...}`,
      `GET ${R}/git/blobs/{sha}`,
    ],
    list_files: [`GET ${R}/contents`, `GET ${R}/git/trees/{ref...}`, "GET /search/code"],
    list_tags: [
      `GET ${R}/tags`,
      `GET ${R}/git/tags/{sha}`,
      `GET ${R}/git/ref/tags/{tag...}`,
      `GET ${R}/git/refs/tags/{tag...}`,
      `GET ${R}/git/matching-refs/tags`,
      `GET ${R}/git/matching-refs/tags/{prefix...}`,
    ],
    create_repository: [
      "POST /user/repos",
      "POST /orgs/{org}/repos",
      `POST ${R}/generate`,
      `POST ${R}/forks`,
    ],
    update_repository_settings: [
      `PUT ${R}/topics`,
      `PUT ${R}/vulnerability-alerts`,
      `DELETE ${R}/vulnerability-alerts`,
      `PUT ${R}/automated-security-fixes`,
      `DELETE ${R}/automated-security-fixes`,
      `PUT ${R}/private-vulnerability-reporting`,
      `DELETE ${R}/private-vulnerability-reporting`,
      `PUT ${R}/actions/permissions`,
      `PUT ${R}/actions/permissions/{setting...}`,
    ],
    update_branch: [
      `PATCH ${R}/git/refs/heads/{branch...}`,
      `POST ${R}/branches/{branch...}/rename`,
    ],
    commit_file: [`PUT ${R}/contents/{path...}`, `POST ${R}/git/blobs`, `POST ${R}/git/commits`],
    delete_file: [`DELETE ${R}/contents/{path...}`],
    delete_branch: [`DELETE ${R}/git/refs/heads/{branch...}`],
    delete_repository: [`DELETE ${R}`],
    list_issues: ["GET /issues", "GET /user/issues", "GET /orgs/{org}/issues", `GET ${R}/issues`],
    search_issues: ["GET /search/issues"],
    get_issue: [
      `GET ${R}/issues/{number}`,
      `GET ${R}/issues/{number}/timeline`,
      `GET ${R}/issues/{number}/events`,
      `GET ${R}/issues/{number}/parent`,
      `GET ${R}/issues/{number}/sub_issues`,
    ],
    list_issue_comments: [
      `GET ${R}/issues/{number}/comments`,
      `GET ${R}/issues/comments`,
      `GET ${R}/issues/comments/{id}`,
    ],
    list_labels: [
      `GET ${R}/labels`,
      `GET ${R}/labels/{name...}`,
      `GET ${R}/issues/{number}/labels`,
      `GET ${R}/milestones/{number}/labels`,
      "GET /search/labels",
    ],
    list_milestones: [`GET ${R}/milestones`, `GET ${R}/milestones/{number}`],
    create_issue: [`POST ${R}/issues`],
    edit_issue: [`PUT ${R}/issues/{number}/lock`, `DELETE ${R}/issues/{number}/lock`],
    add_issue_labels: [`POST ${R}/issues/{number}/labels`],
    remove_issue_label: [
      `DELETE ${R}/issues/{number}/labels/{name...}`,
      `DELETE ${R}/issues/{number}/labels`,
    ],
    assign_issue: [`POST ${R}/issues/{number}/assignees`, `DELETE ${R}/issues/{number}/assignees`],
    create_label: [`POST ${R}/labels`],
    create_milestone: [`POST ${R}/milestones`],
    edit_comment: [
      `PATCH ${R}/issues/comments/{id}`,
      `PATCH ${R}/pulls/comments/{id}`,
      `PATCH ${R}/comments/{id}`,
    ],
    comment_on_issue: [`POST ${R}/issues/{number}/comments`],
    delete_comment: [
      `DELETE ${R}/issues/comments/{id}`,
      `DELETE ${R}/pulls/comments/{id}`,
      `DELETE ${R}/comments/{id}`,
    ],
    list_pull_requests: [`GET ${R}/pulls`, `GET ${R}/commits/{ref...}/pulls`],
    get_pull_request: [
      `GET ${R}/pulls/{number}`,
      `GET ${R}/pulls/{number}/commits`,
      `GET ${R}/pulls/{number}/merge`,
    ],
    list_pull_request_files: [`GET ${R}/pulls/{number}/files`],
    list_reviews: [
      `GET ${R}/pulls/{number}/reviews`,
      `GET ${R}/pulls/{number}/reviews/{id}`,
      `GET ${R}/pulls/{number}/requested_reviewers`,
    ],
    list_review_comments: [
      `GET ${R}/pulls/{number}/comments`,
      `GET ${R}/pulls/{number}/reviews/{id}/comments`,
      `GET ${R}/pulls/comments`,
      `GET ${R}/pulls/comments/{id}`,
    ],
    list_checks: [
      `GET ${R}/commits/{ref...}/check-runs`,
      `GET ${R}/commits/{ref...}/check-suites`,
      `GET ${R}/commits/{ref...}/status`,
      `GET ${R}/commits/{ref...}/statuses`,
      `GET ${R}/statuses/{ref...}`,
      `GET ${R}/check-runs/{id}`,
      `GET ${R}/check-runs/{id}/annotations`,
      `GET ${R}/check-suites/{id}`,
      `GET ${R}/check-suites/{id}/check-runs`,
    ],
    create_pull_request: [`POST ${R}/pulls`],
    edit_pull_request: [`PATCH ${R}/pulls/{number}`],
    request_reviewers: [
      `POST ${R}/pulls/{number}/requested_reviewers`,
      `DELETE ${R}/pulls/{number}/requested_reviewers`,
    ],
    submit_review: [
      `POST ${R}/pulls/{number}/reviews`,
      `PUT ${R}/pulls/{number}/reviews/{id}`,
      `POST ${R}/pulls/{number}/reviews/{id}/events`,
      `PUT ${R}/pulls/{number}/reviews/{id}/dismissals`,
      `DELETE ${R}/pulls/{number}/reviews/{id}`,
    ],
    reply_to_review_comment: [
      `POST ${R}/pulls/{number}/comments`,
      `POST ${R}/pulls/{number}/comments/{id}/replies`,
    ],
    list_workflows: [
      `GET ${R}/actions/workflows`,
      `GET ${R}/actions/workflows/{workflow}`,
      `GET ${R}/actions/workflows/{workflow}/timing`,
    ],
    list_workflow_runs: [`GET ${R}/actions/runs`, `GET ${R}/actions/workflows/{workflow}/runs`],
    get_workflow_run: [
      `GET ${R}/actions/runs/{id}`,
      `GET ${R}/actions/runs/{id}/attempts/{attempt}`,
      `GET ${R}/actions/runs/{id}/timing`,
      `GET ${R}/actions/runs/{id}/approvals`,
      `GET ${R}/actions/runs/{id}/pending_deployments`,
    ],
    list_run_jobs: [
      `GET ${R}/actions/runs/{id}/jobs`,
      `GET ${R}/actions/runs/{id}/attempts/{attempt}/jobs`,
      `GET ${R}/actions/jobs/{id}`,
    ],
    list_run_artifacts: [
      `GET ${R}/actions/runs/{id}/artifacts`,
      `GET ${R}/actions/artifacts`,
      `GET ${R}/actions/artifacts/{id}`,
    ],
    start_workflow: [`POST ${R}/actions/workflows/{workflow}/dispatches`, `POST ${R}/dispatches`],
    rerun_workflow: [
      `POST ${R}/actions/runs/{id}/rerun`,
      `POST ${R}/actions/runs/{id}/rerun-failed-jobs`,
      `POST ${R}/actions/jobs/{id}/rerun`,
    ],
    cancel_workflow_run: [
      `POST ${R}/actions/runs/{id}/cancel`,
      `POST ${R}/actions/runs/{id}/force-cancel`,
    ],
    enable_workflow: [`PUT ${R}/actions/workflows/{workflow}/enable`],
    disable_workflow: [`PUT ${R}/actions/workflows/{workflow}/disable`],
    delete_workflow_run: [`DELETE ${R}/actions/runs/{id}`],
    list_releases: [`GET ${R}/releases`],
    get_release: [
      `GET ${R}/releases/{id}`,
      `GET ${R}/releases/latest`,
      `GET ${R}/releases/tags/{tag...}`,
      `GET ${R}/releases/{id}/assets`,
      `GET ${R}/releases/assets/{id}`,
    ],
    edit_release: [`PATCH ${R}/releases/assets/{id}`],
    delete_release: [`DELETE ${R}/releases/{id}`],
    get_me: ["GET /user", "GET /user/emails"],
    list_notifications: [
      "GET /notifications",
      "GET /notifications/threads/{id}",
      `GET ${R}/notifications`,
    ],
    list_organizations: [
      "GET /user/orgs",
      "GET /users/{user}/orgs",
      "GET /organizations",
      "GET /orgs/{org}",
      "GET /user/memberships/orgs",
      "GET /user/memberships/orgs/{org}",
    ],
    list_teams: [
      "GET /orgs/{org}/teams",
      "GET /orgs/{org}/teams/{team}",
      "GET /orgs/{org}/teams/{team}/members",
      "GET /teams/{id}",
      "GET /teams/{id}/members",
      "GET /user/teams",
      `GET ${R}/teams`,
    ],
    list_actions_variables: [
      ...kept("variables").flatMap((place) => [`GET ${place}`, `GET ${place}/{name}`]),
      `GET ${R}/actions/organization-variables`,
      `GET ${R}/agents/organization-variables`,
    ],
    list_actions_secret_names: [
      ...SECRETS.flatMap((place) => [`GET ${place}`, `GET ${place}/{name}`]),
      `GET ${R}/actions/organization-secrets`,
      `GET ${R}/agents/organization-secrets`,
      `GET ${R}/dependabot/organization-secrets`,
      `GET ${R}/codespaces/organization-secrets`,
    ],
    list_webhooks: [
      `GET ${R}/hooks`,
      `GET ${R}/hooks/{id}`,
      "GET /orgs/{org}/hooks",
      "GET /orgs/{org}/hooks/{id}",
    ],
    list_rulesets: [
      `GET ${R}/rulesets`,
      `GET ${R}/rulesets/{id}`,
      `GET ${R}/rules/branches/{branch...}`,
      "GET /orgs/{org}/rulesets",
      "GET /orgs/{org}/rulesets/{id}",
      `GET ${R}/branches/{branch...}/protection`,
      `GET ${R}/branches/{branch...}/protection/{part...}`,
    ],
    list_collaborators: [
      `GET ${R}/collaborators`,
      `GET ${R}/collaborators/{user}`,
      `GET ${R}/collaborators/{user}/permission`,
      `GET ${R}/invitations`,
      "GET /orgs/{org}/members",
      "GET /orgs/{org}/outside_collaborators",
    ],
    list_security_alerts: [
      ...["dependabot", "code-scanning", "secret-scanning"].flatMap((kind) => [
        `GET ${R}/${kind}/alerts`,
        `GET ${R}/${kind}/alerts/{number}`,
        `GET /orgs/{org}/${kind}/alerts`,
        `GET /enterprises/{enterprise}/${kind}/alerts`,
      ]),
    ],
    mark_notifications_read: [
      "PUT /notifications",
      "PATCH /notifications/threads/{id}",
      "DELETE /notifications/threads/{id}",
      `PUT ${R}/notifications`,
    ],
    set_actions_variable: kept("variables").flatMap((place) => [
      `POST ${place}`,
      `PATCH ${place}/{name}`,
    ]),
    change_rulesets: [
      `POST ${R}/rulesets`,
      `PUT ${R}/rulesets/{id}`,
      `DELETE ${R}/rulesets/{id}`,
      "POST /orgs/{org}/rulesets",
      "PUT /orgs/{org}/rulesets/{id}",
      "DELETE /orgs/{org}/rulesets/{id}",
      `PUT ${R}/branches/{branch...}/protection`,
      `DELETE ${R}/branches/{branch...}/protection`,
      ...["POST", "PUT", "PATCH", "DELETE"].map(
        (method) => `${method} ${R}/branches/{branch...}/protection/{part...}`,
      ),
    ],
    change_collaborators: [
      `PUT ${R}/collaborators/{user}`,
      `DELETE ${R}/collaborators/{user}`,
      `PATCH ${R}/invitations/{id}`,
      `DELETE ${R}/invitations/{id}`,
    ],
    // Handing a repository to someone else takes it away as a delete does.
    other_delete: [`POST ${R}/transfer`],
  },
  shared: [
    {
      routes: [`PATCH ${R}`],
      may: ["update_repository_settings"],
      decide: settingsKeeping("default_branch"),
    },
    {
      routes: [`POST ${R}/git/refs`],
      may: ["create_branch"],
      decide: (fields) => ({
        action: /^refs\/heads\//.test(String(fields.get("ref"))) ? "create_branch" : "other_change",
      }),
    },
    { routes: [`POST ${R}/git/trees`], may: ["commit_file", "delete_file"], decide: treeAction },
    {
      routes: [`PATCH ${R}/issues/{number}`],
      may: ["edit_issue", "close_issue", "reopen_issue", "assign_issue"],
      decide: byFields("edit_issue", {
        state: (state) => (lower(state) === "open" ? "reopen_issue" : "close_issue"),
        state_reason: (why) => (lower(why) === "reopened" ? "reopen_issue" : "close_issue"),
        assignee: () => "assign_issue",
        assignees: () => "assign_issue",
        labels: () => WHOLE_LABELS,
      }),
    },
    {
      routes: [`PUT ${R}/issues/{number}/labels`],
      may: [],
      decide: () => WHOLE_LABELS,
    },
    {
      // GitHub publishes a new release at once unless it is asked for as a draft.
      routes: [`POST ${R}/releases`],
      may: ["create_release", "publish_release"],
      decide: (fields) => ({
        action: fields.get("draft") === true ? "create_release" : "publish_release",
      }),
    },
    {
      routes: [`PATCH ${R}/releases/{id}`],
      may: ["edit_release", "publish_release"],
      decide: (fields) => {
        if (!fields.has("draft") || fields.get("draft") === true) return { action: "edit_release" };
        return fields.has("name") || fields.has("body")
          ? mixed(["edit_release", "publish_release"])
          : { action: "publish_release" };
      },
    },
  ],
  refused: [
    {
      routes: [
        `PUT ${R}/pulls/{number}/merge`,
        `PUT ${R}/pulls/{number}/merge-async`,
        `PUT ${R}/pulls/{number}/update-branch`,
        `POST ${R}/merges`,
        `POST ${R}/merge-upstream`,
        `PUT /agents${R}/pulls/{number}/agent-merge`,
      ],
      why: merges,
    },
  ],
  postPatches: true,
  canonical: (segments, writes) => {
    const [root = "", id, ...rest] = segments;
    const said = root.toLowerCase();
    // GitHub also answers by number: `/repositories/7/issues` is a page's own next link.
    if (said === "repositories" && id !== undefined)
      return writes
        ? // i18n-exempt: words served to the crew, which stay English
          { refused: "Name the repository as /repos/{owner}/{repo} in a change." }
        : ["repos", "{id}", id, ...rest];
    if (said === "organizations" && id !== undefined) return ["orgs", id, ...rest];
    if (said === "user" && id !== undefined && /^\d+$/.test(id)) return ["users", id, ...rest];
    return segments;
  },
};
