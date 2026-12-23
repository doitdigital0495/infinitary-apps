import {
  byFields,
  type Fields,
  type ForgeRoutes,
  type Meaning,
  merges,
  mixed,
  settingsKeeping,
} from "./routes";

const P = "/projects/{id}";
const G = "/groups/{id}";
const MR = `${P}/merge_requests/{iid}`;
const ISSUE = `${P}/issues/{iid}`;
/** GitLab's newer name for issues, epics and tasks alike. */
const WORK_ITEMS = [P, G, "/namespaces/{id}"].map((place) => `${place}/-/work_items`);
const said = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");

// i18n-exempt: words served to the crew, which stay English
const WHOLE_LABELS = {
  refused:
    "Setting the whole label list adds and removes at once. Use add_issue_labels with add_labels and remove_issue_label with remove_labels.",
};

/**
 * A commit's `delete` entries take files out, which is an action of its own.
 * GitLab also reads the list from the query, where its entries cannot be told
 * apart here, so only a list in the body is sent.
 */
function commitAction(fields: Fields): Meaning {
  const entries = fields.get("actions");
  if (!Array.isArray(entries))
    return {
      // i18n-exempt: words served to the crew, which stay English
      refused: "Give actions as a list in the JSON body, never in the path. Nothing was sent.",
    };
  const removed = entries.filter(
    (entry) =>
      entry !== null &&
      typeof entry === "object" &&
      said((entry as { action?: unknown }).action) === "delete",
  ).length;
  if (removed === 0) return { action: "commit_files" };
  return removed === entries.length
    ? { action: "delete_file" }
    : mixed(["commit_files", "delete_file"]);
}

/**
 * GitLab runs a line that starts with a slash and a word as a quick action:
 * `/merge` in a comment merges, and `/close` closes. No action's words may
 * do another's work, so text holding one is refused wherever GitLab reads it.
 */
const QUICK_ACTION = /^[ \t]*\/[a-z_]+(?=\s|$)/im;
const TEXTS = ["body", "description", "note"];
const READS_QUICK_ACTIONS = new Set([
  "issues",
  "merge_requests",
  "epics",
  "work_items",
  "commits",
  "notes",
  "discussions",
]);

function quickActionRefusal(
  segments: readonly string[],
  fields: Fields,
): { refused: string } | undefined {
  if (!segments.some((segment) => READS_QUICK_ACTIONS.has(segment.toLowerCase()))) return undefined;
  for (const name of TEXTS) {
    const text = fields.get(name);
    const found = typeof text === "string" ? QUICK_ACTION.exec(text)?.[0].trim() : undefined;
    if (found)
      return {
        // i18n-exempt: words served to the crew, which stay English
        refused: `GitLab would run the line that starts with ${found} as a command. Use the action that does it, or put the line in backticks. Nothing was sent.`,
      };
  }
  return undefined;
}

const VARIABLES = [
  `${P}/variables`,
  `${G}/variables`,
  "/admin/ci/variables",
  `${P}/pipeline_schedules/{schedule}/variables`,
];

const noteRoutes = (method: string, place: string) => [
  `${method} ${place}/notes/{note}`,
  `${method} ${place}/discussions/{discussion}/notes/{note}`,
];

/** What `/search` answers for each scope; the rest is `other_read`. */
const SEARCHES: Readonly<Record<string, string>> = {
  projects: "search_projects",
  issues: "search_issues",
  work_items: "search_issues",
  merge_requests: "list_merge_requests",
  milestones: "list_milestones",
  commits: "list_commits",
  blobs: "list_files",
};

/** GitLab's routes under `/api/v4` (docs/integrations.md, "GitLab"). */
// i18n-exempt: a host's REST routes, and refusals served to the crew
export const GITLAB_ROUTES: ForgeRoutes = {
  own: {
    list_projects: [`GET ${G}/projects`, `GET ${G}/projects/shared`, "GET /users/{user}/projects"],
    get_project: [`GET ${P}`, `GET ${P}/languages`],
    list_branches: [`GET ${P}/repository/branches`],
    get_branch: [`GET ${P}/repository/branches/{branch...}`],
    list_commits: [`GET ${P}/repository/commits`],
    get_commit: [
      `GET ${P}/repository/commits/{sha...}`,
      `GET ${P}/repository/commits/{sha...}/diff`,
      `GET ${P}/repository/commits/{sha...}/refs`,
      `GET ${P}/repository/commits/{sha...}/comments`,
      `GET ${P}/repository/commits/{sha...}/statuses`,
      `GET ${P}/repository/commits/{sha...}/signature`,
    ],
    compare_commits: [`GET ${P}/repository/compare`, `GET ${P}/repository/merge_base`],
    read_file: [
      `GET ${P}/repository/files/{path...}`,
      `GET ${P}/repository/blobs/{sha}`,
      `GET ${P}/repository/blobs/{sha}/raw`,
    ],
    list_files: [`GET ${P}/repository/tree`],
    list_tags: [`GET ${P}/repository/tags`, `GET ${P}/repository/tags/{tag...}`],
    create_project: ["POST /projects", "POST /projects/user/{user}", `POST ${P}/fork`],
    update_project_settings: [
      `POST ${P}/archive`,
      `POST ${P}/unarchive`,
      `PUT ${P}/avatar`,
      `POST ${P}/push_rule`,
      `PUT ${P}/push_rule`,
    ],
    create_branch: [`POST ${P}/repository/branches`],
    commit_files: [
      `POST ${P}/repository/files/{path...}`,
      `PUT ${P}/repository/files/{path...}`,
      `POST ${P}/repository/commits/{sha...}/cherry_pick`,
      `POST ${P}/repository/commits/{sha...}/revert`,
    ],
    delete_file: [`DELETE ${P}/repository/files/{path...}`],
    delete_branch: [
      `DELETE ${P}/repository/branches/{branch...}`,
      `DELETE ${P}/repository/merged_branches`,
    ],
    delete_project: [`DELETE ${P}`],
    get_issue: [
      ISSUE,
      `${ISSUE}/links`,
      `${ISSUE}/related_merge_requests`,
      `${ISSUE}/closed_by`,
      `${ISSUE}/participants`,
      "/issues/{issue}",
      ...WORK_ITEMS.map((place) => `${place}/{iid}`),
    ].map((path) => `GET ${path}`),
    list_issue_notes: [
      `GET ${ISSUE}/notes`,
      `GET ${ISSUE}/notes/{note}`,
      `GET ${ISSUE}/discussions`,
      `GET ${ISSUE}/discussions/{discussion}`,
      `GET ${ISSUE}/discussions/{discussion}/notes`,
      `GET ${ISSUE}/discussions/{discussion}/notes/{note}`,
      ...WORK_ITEMS.flatMap((place) => [
        `GET ${place}/{iid}/notes`,
        `GET ${place}/{iid}/notes/{note}`,
        `GET ${place}/{iid}/discussions`,
        `GET ${place}/{iid}/discussions/{discussion}`,
      ]),
    ],
    list_labels: [P, G].flatMap((place) => [
      `GET ${place}/labels`,
      `GET ${place}/labels/{label...}`,
    ]),
    list_milestones: [P, G].flatMap((place) => [
      `GET ${place}/milestones`,
      `GET ${place}/milestones/{milestone}`,
    ]),
    create_issue: [`POST ${P}/issues`, ...WORK_ITEMS.map((place) => `POST ${place}`)],
    comment_on_issue: [
      `POST ${ISSUE}/notes`,
      `POST ${ISSUE}/discussions`,
      `POST ${ISSUE}/discussions/{discussion}/notes`,
      ...WORK_ITEMS.flatMap((place) => [
        `POST ${place}/{iid}/notes`,
        `POST ${place}/{iid}/discussions`,
        `POST ${place}/{iid}/discussions/{discussion}/notes`,
      ]),
    ],
    edit_note: [
      ...noteRoutes("PUT", ISSUE),
      `PUT ${MR}/notes/{note}`,
      ...WORK_ITEMS.flatMap((place) => noteRoutes("PUT", `${place}/{iid}`)),
    ],
    create_label: [`POST ${P}/labels`, `POST ${G}/labels`],
    create_milestone: [`POST ${P}/milestones`, `POST ${G}/milestones`],
    delete_note: [
      ...noteRoutes("DELETE", ISSUE),
      ...noteRoutes("DELETE", MR),
      ...WORK_ITEMS.flatMap((place) => noteRoutes("DELETE", `${place}/{iid}`)),
    ],
    create_merge_request: [`POST ${P}/merge_requests`],
    comment_on_merge_request: [
      `POST ${MR}/notes`,
      `POST ${MR}/discussions`,
      `POST ${MR}/draft_notes`,
      `PUT ${MR}/draft_notes/{note}`,
      `PUT ${MR}/draft_notes/{note}/publish`,
      `POST ${MR}/draft_notes/bulk_publish`,
    ],
    reply_to_discussion: [`POST ${MR}/discussions/{discussion}/notes`],
    list_merge_requests: [
      "GET /merge_requests",
      `GET ${G}/merge_requests`,
      `GET ${P}/merge_requests`,
      `GET ${P}/repository/commits/{sha...}/merge_requests`,
    ],
    get_merge_request: [
      MR,
      `${MR}/commits`,
      `${MR}/participants`,
      `${MR}/reviewers`,
      `${MR}/closes_issues`,
      `${MR}/related_issues`,
    ].map((path) => `GET ${path}`),
    list_merge_request_changes: [
      `GET ${MR}/diffs`,
      `GET ${MR}/changes`,
      `GET ${MR}/raw_diffs`,
      `GET ${MR}/versions`,
      `GET ${MR}/versions/{version}`,
    ],
    list_merge_request_discussions: [
      `GET ${MR}/discussions`,
      `GET ${MR}/discussions/{discussion}`,
      `GET ${MR}/discussions/{discussion}/notes`,
      `GET ${MR}/discussions/{discussion}/notes/{note}`,
      `GET ${MR}/notes`,
      `GET ${MR}/notes/{note}`,
      `GET ${MR}/draft_notes`,
      `GET ${MR}/draft_notes/{note}`,
    ],
    list_merge_request_approvals: [
      `GET ${MR}/approvals`,
      `GET ${MR}/approval_state`,
      `GET ${MR}/approval_rules`,
      `GET ${MR}/approval_rules/{rule}`,
      `GET ${P}/approvals`,
      `GET ${P}/approval_rules`,
      `GET ${P}/approval_rules/{rule}`,
    ],
    list_merge_request_pipelines: [`GET ${MR}/pipelines`],
    approve_merge_request: [
      `POST ${MR}/approve`,
      `POST ${MR}/unapprove`,
      `PUT ${MR}/reset_approvals`,
    ],
    resolve_discussion: [`PUT ${MR}/discussions/{discussion}`],
    list_pipelines: [`GET ${P}/pipelines`],
    get_pipeline: [
      `GET ${P}/pipelines/{pipeline}`,
      `GET ${P}/pipelines/latest`,
      `GET ${P}/pipelines/{pipeline}/test_report`,
      `GET ${P}/pipelines/{pipeline}/test_report_summary`,
    ],
    list_pipeline_jobs: [
      `GET ${P}/pipelines/{pipeline}/jobs`,
      `GET ${P}/pipelines/{pipeline}/bridges`,
      `GET ${P}/jobs`,
      `GET ${P}/jobs/{job}`,
      `GET ${P}/jobs/{job}/trace`,
    ],
    list_pipeline_schedules: [
      `GET ${P}/pipeline_schedules`,
      `GET ${P}/pipeline_schedules/{schedule}`,
      `GET ${P}/pipeline_schedules/{schedule}/pipelines`,
    ],
    start_pipeline: [
      `POST ${P}/pipeline`,
      `POST ${P}/trigger/pipeline`,
      `POST ${P}/ref/{ref}/trigger/pipeline`,
      `POST ${P}/pipeline_schedules/{schedule}/play`,
      `POST ${MR}/pipelines`,
    ],
    retry_pipeline: [`POST ${P}/pipelines/{pipeline}/retry`],
    cancel_pipeline: [`POST ${P}/pipelines/{pipeline}/cancel`, `POST ${P}/jobs/{job}/cancel`],
    retry_job: [`POST ${P}/jobs/{job}/retry`],
    start_manual_job: [`POST ${P}/jobs/{job}/play`],
    delete_pipeline: [`DELETE ${P}/pipelines/{pipeline}`],
    list_releases: [`GET ${P}/releases`, `GET ${G}/releases`],
    get_release: [`GET ${P}/releases/{tag...}`],
    create_release: [`POST ${P}/releases`],
    edit_release: [
      `PUT ${P}/releases/{tag}`,
      `POST ${P}/releases/{tag}/assets/links`,
      `PUT ${P}/releases/{tag}/assets/links/{link}`,
    ],
    delete_release: [`DELETE ${P}/releases/{tag}`],
    get_me: ["GET /user", "GET /user/emails", "GET /personal_access_tokens/self"],
    list_todos: ["GET /todos"],
    list_groups: [
      "GET /groups",
      `GET ${G}`,
      `GET ${G}/subgroups`,
      `GET ${G}/descendant_groups`,
      "GET /namespaces",
      "GET /namespaces/{id}",
    ],
    list_variable_names: [
      ...VARIABLES.flatMap((place) => [`GET ${place}`, `GET ${place}/{key}`]),
      `GET ${P}/pipelines/{pipeline}/variables`,
    ],
    list_webhooks: [
      `GET ${P}/hooks`,
      `GET ${P}/hooks/{hook}`,
      `GET ${G}/hooks`,
      `GET ${G}/hooks/{hook}`,
      "GET /hooks",
      "GET /hooks/{hook}",
    ],
    list_protected_branches: [P, G].flatMap((place) => [
      `GET ${place}/protected_branches`,
      `GET ${place}/protected_branches/{branch...}`,
    ]),
    list_members: [P, G].flatMap((place) => [
      `GET ${place}/members`,
      `GET ${place}/members/all`,
      `GET ${place}/members/{user}`,
      `GET ${place}/members/all/{user}`,
      `GET ${place}/invitations`,
    ]),
    mark_todo_done: ["POST /todos/{todo}/mark_as_done", "POST /todos/mark_as_done"],
    set_variable: VARIABLES.flatMap((place) => [`POST ${place}`, `PUT ${place}/{key}`]),
    change_protected_branches: [P, G].flatMap((place) => [
      `POST ${place}/protected_branches`,
      `PATCH ${place}/protected_branches/{branch...}`,
      `DELETE ${place}/protected_branches/{branch...}`,
    ]),
    change_members: [P, G].flatMap((place) => [
      `POST ${place}/members`,
      `PUT ${place}/members/{user}`,
      `DELETE ${place}/members/{user}`,
      `POST ${place}/invitations`,
      `PUT ${place}/invitations/{email}`,
      `DELETE ${place}/invitations/{email}`,
      `POST ${place}/share`,
      `DELETE ${place}/share/{group}`,
    ]),
    // Handing a project to another group, or erasing a job's log and files, takes them away as a delete does.
    other_delete: [`PUT ${P}/transfer`, `POST ${P}/jobs/{job}/erase`],
  },
  shared: [
    {
      routes: [`PUT ${P}`],
      may: ["update_project_settings"],
      decide: settingsKeeping("default_branch", "update_project_settings"),
    },
    {
      routes: ["GET /projects"],
      may: ["list_projects", "search_projects"],
      decide: (fields) => ({ action: fields.has("search") ? "search_projects" : "list_projects" }),
    },
    {
      routes: [
        "GET /issues",
        `GET ${G}/issues`,
        `GET ${P}/issues`,
        ...WORK_ITEMS.map((place) => `GET ${place}`),
      ],
      may: ["list_issues", "search_issues"],
      decide: (fields) => ({ action: fields.has("search") ? "search_issues" : "list_issues" }),
    },
    {
      // `/-/search` is GitLab's older spelling of a project's and a group's search.
      routes: [
        "GET /search",
        ...[P, G].flatMap((place) => [`GET ${place}/search`, `GET ${place}/-/search`]),
      ],
      may: [...new Set(Object.values(SEARCHES))],
      decide: (fields) => ({ action: SEARCHES[said(fields.get("scope"))] ?? "other_read" }),
    },
    {
      routes: [`POST ${P}/repository/commits`],
      may: ["commit_files", "delete_file"],
      decide: commitAction,
    },
    {
      routes: [`PUT ${ISSUE}`],
      may: [
        "edit_issue",
        "close_issue",
        "reopen_issue",
        "assign_issue",
        "add_issue_labels",
        "remove_issue_label",
      ],
      decide: byFields("edit_issue", {
        state_event: (event) => (said(event) === "reopen" ? "reopen_issue" : "close_issue"),
        assignee_id: () => "assign_issue",
        assignee_ids: () => "assign_issue",
        add_labels: () => "add_issue_labels",
        remove_labels: () => "remove_issue_label",
        labels: () => WHOLE_LABELS,
      }),
    },
    {
      routes: [`PUT ${MR}/discussions/{discussion}/notes/{note}`],
      may: ["edit_note", "resolve_discussion"],
      decide: byFields("edit_note", { resolved: () => "resolve_discussion" }),
    },
    {
      routes: [`PUT ${MR}`],
      may: ["edit_merge_request", "request_reviewers"],
      decide: byFields("edit_merge_request", {
        reviewer_id: () => "request_reviewers",
        reviewer_ids: () => "request_reviewers",
      }),
    },
  ],
  guard: quickActionRefusal,
  refused: [
    {
      routes: [
        `PUT ${MR}/merge`,
        `POST ${P}/merge_trains/merge_requests/{iid}`,
        `PUT ${P}/merge_trains/merge_requests/{iid}`,
      ],
      why: merges,
    },
    {
      // One request here sets state, people and labels in fields of its own shape.
      routes: WORK_ITEMS.map((place) => `PATCH ${place}/{iid}`),
      why: () =>
        // i18n-exempt: words served to the crew, which stay English
        "Change an issue at PUT /projects/{id}/issues/{issue_iid}, where each action's fields are its own.",
    },
    {
      // Both commit to a branch, and `commit_files` owns the one route a commit takes here.
      routes: [`PUT ${P}/repository/submodules/{path...}`, `POST ${P}/repository/changelog`],
      why: () =>
        // i18n-exempt: words served to the crew, which stay English
        `This route commits without saying which branch it moves. Use commit_files with POST /projects/{id}/repository/commits.`,
    },
  ],
  canonical: (segments) => segments,
};
