import {
  type Decide,
  type Fields,
  type ForgeRoutes,
  merges,
  mixed,
  settingsKeeping,
} from "./routes";

const R = "/repositories/{workspace}/{repo_slug}";
const PR = `${R}/pullrequests/{id}`;

/**
 * Bitbucket takes a pull request's reviewers and its other words in one
 * request, and a server clears what the request leaves out, so a call that
 * holds both is whichever action is asked, and the other's fields must be as
 * they are (`Meaning.or`).
 */
export const pullRequestEdit: Decide = (fields) => {
  const names = [...fields.keys()].filter((name) => name !== "version" && name !== "id");
  if (!names.includes("reviewers")) return { action: "edit_pull_request" };
  return names.length === 1
    ? { action: "request_reviewers" }
    : { action: "request_reviewers", or: "edit_pull_request" };
};

/** A comment under another is a reply. */
export const commentKind: Decide = (fields) => ({
  action: fields.get("parent") ? "reply_to_comment" : "comment_on_pull_request",
});

/**
 * A commit through `src`: each field is a file's new content, and a path
 * listed in `files` with no content is a file taken out.
 */
function commitAction(fields: Fields) {
  const about = new Set(["message", "author", "parents", "branch", "files"]);
  const listed = fields.get("files");
  const files = (Array.isArray(listed) ? listed : listed === undefined ? [] : [listed]).map(String);
  const bare = (path: string) => path.replace(/^\//, "");
  const written = new Set([...fields.keys()].filter((name) => !about.has(name)).map(bare));
  const removed = files.filter((path) => !written.has(bare(path)));
  if (removed.length === 0) return { action: "commit_files" };
  return written.size === 0 ? { action: "other_delete" } : mixed(["commit_files", "other_delete"]);
}

const VARIABLES = [
  `${R}/pipelines_config/variables`,
  `${R}/deployments_config/environments/{environment}/variables`,
  "/workspaces/{workspace}/pipelines-config/variables",
  "/teams/{username}/pipelines_config/variables",
  "/users/{user}/pipelines_config/variables",
];

/** Bitbucket Cloud's routes under `/2.0` (docs/integrations.md, "Bitbucket"). */
// i18n-exempt: a host's REST routes, and refusals served to the crew
export const BITBUCKET_ROUTES: ForgeRoutes = {
  own: {
    get_repository: [`GET ${R}`],
    list_branches: [`GET ${R}/refs/branches`, `GET ${R}/refs`],
    get_branch: [`GET ${R}/refs/branches/{branch...}`],
    list_commits: [
      `GET ${R}/commits`,
      `GET ${R}/commits/{revision...}`,
      `GET ${R}/filehistory/{commit}/{path...}`,
    ],
    get_commit: [`GET ${R}/commit/{commit}`, `GET ${R}/commit/{commit}/comments`],
    compare_commits: [
      `GET ${R}/diff/{spec...}`,
      `GET ${R}/diffstat/{spec...}`,
      `GET ${R}/patch/{spec...}`,
      `GET ${R}/merge-base/{spec...}`,
    ],
    list_tags: [`GET ${R}/refs/tags`, `GET ${R}/refs/tags/{tag...}`],
    create_repository: [`POST ${R}`, `POST ${R}/forks`],
    update_repository_settings: [
      `PUT ${R}/branching-model/settings`,
      `PUT ${R}/pipelines_config`,
      `PUT ${R}/override-settings`,
    ],
    create_branch: [`POST ${R}/refs/branches`],
    delete_branch: [`DELETE ${R}/refs/branches/{branch...}`],
    delete_repository: [`DELETE ${R}`],
    list_issues: [`GET ${R}/issues`],
    get_issue: [`GET ${R}/issues/{issue}`, `GET ${R}/issues/{issue}/changes`],
    list_issue_comments: [
      `GET ${R}/issues/{issue}/comments`,
      `GET ${R}/issues/{issue}/comments/{comment}`,
    ],
    create_issue: [`POST ${R}/issues`],
    edit_issue: [`PUT ${R}/issues/{issue}`, `POST ${R}/issues/{issue}/changes`],
    comment_on_issue: [`POST ${R}/issues/{issue}/comments`],
    list_pull_requests: [
      `GET ${R}/pullrequests`,
      `GET ${R}/commit/{commit}/pullrequests`,
      "GET /pullrequests/{user}",
      "GET /workspaces/{workspace}/pullrequests/{user}",
    ],
    get_pull_request: [
      `GET ${PR}`,
      `GET ${PR}/commits`,
      `GET ${PR}/activity`,
      `GET ${PR}/merge/task-status/{task}`,
    ],
    list_pull_request_files: [`GET ${PR}/diffstat`, `GET ${PR}/diff`, `GET ${PR}/patch`],
    list_pull_request_comments: [
      `GET ${PR}/comments`,
      `GET ${PR}/comments/{comment}`,
      `GET ${PR}/tasks`,
      `GET ${PR}/tasks/{task}`,
    ],
    list_build_statuses: [
      `GET ${PR}/statuses`,
      `GET ${R}/commit/{commit}/statuses`,
      `GET ${R}/commit/{commit}/statuses/build/{key}`,
    ],
    create_pull_request: [`POST ${R}/pullrequests`],
    decline_pull_request: [`POST ${PR}/decline`],
    approve_pull_request: [`POST ${PR}/approve`, `DELETE ${PR}/approve`],
    request_changes: [`POST ${PR}/request-changes`, `DELETE ${PR}/request-changes`],
    delete_comment: [
      `DELETE ${PR}/comments/{comment}`,
      `DELETE ${R}/issues/{issue}/comments/{comment}`,
    ],
    list_pipelines: [`GET ${R}/pipelines`],
    get_pipeline: [`GET ${R}/pipelines/{pipeline}`],
    list_pipeline_steps: [
      `GET ${R}/pipelines/{pipeline}/steps`,
      `GET ${R}/pipelines/{pipeline}/steps/{step}`,
    ],
    start_pipeline: [`POST ${R}/pipelines`],
    stop_pipeline: [`POST ${R}/pipelines/{pipeline}/stopPipeline`],
    list_downloads: [`GET ${R}/downloads`, `GET ${R}/downloads/{filename}`],
    upload_download: [`POST ${R}/downloads`],
    delete_download: [`DELETE ${R}/downloads/{filename}`],
    get_me: ["GET /user", "GET /user/emails"],
    list_workspaces: [
      "GET /workspaces",
      "GET /workspaces/{workspace}",
      "GET /workspaces/{workspace}/projects",
      "GET /user/workspaces",
      "GET /user/permissions/workspaces",
    ],
    list_webhooks: [
      `GET ${R}/hooks`,
      `GET ${R}/hooks/{hook}`,
      "GET /workspaces/{workspace}/hooks",
      "GET /workspaces/{workspace}/hooks/{hook}",
    ],
    list_variable_names: VARIABLES.flatMap((place) => [`GET ${place}`, `GET ${place}/{variable}`]),
    list_branch_restrictions: [
      `GET ${R}/branch-restrictions`,
      `GET ${R}/branch-restrictions/{restriction}`,
    ],
    set_variable: VARIABLES.flatMap((place) => [`POST ${place}`, `PUT ${place}/{variable}`]),
    change_branch_restrictions: [
      `POST ${R}/branch-restrictions`,
      `PUT ${R}/branch-restrictions/{restriction}`,
      `DELETE ${R}/branch-restrictions/{restriction}`,
    ],
  },
  shared: [
    {
      routes: [`PUT ${R}`],
      may: ["update_repository_settings"],
      decide: settingsKeeping("mainbranch"),
    },
    {
      routes: [
        "GET /repositories",
        "GET /repositories/{workspace}",
        "GET /user/permissions/repositories",
        "GET /user/workspaces/{workspace}/permissions/repositories",
      ],
      may: ["list_repositories", "search_repositories"],
      decide: (fields) => ({
        action: fields.has("q") ? "search_repositories" : "list_repositories",
      }),
    },
    {
      // A folder's path ends with a slash; without it Bitbucket answers a file.
      routes: [`GET ${R}/src/{commit}/{path...}`],
      may: ["read_file", "list_files"],
      decide: (_fields, call) => ({ action: call.trailingSlash ? "list_files" : "read_file" }),
    },
    {
      routes: [
        `GET ${R}/src`,
        `GET ${R}/src/{commit}`,
        "GET /workspaces/{workspace}/search/code",
        "GET /teams/{username}/search/code",
        "GET /users/{user}/search/code",
      ],
      may: ["list_files"],
      decide: () => ({ action: "list_files" }),
    },
    { routes: [`POST ${R}/src`], may: ["commit_files", "other_delete"], decide: commitAction },
    {
      routes: [`PUT ${PR}`],
      may: ["edit_pull_request", "request_reviewers"],
      decide: pullRequestEdit,
    },
    {
      routes: [`POST ${PR}/comments`],
      may: ["comment_on_pull_request", "reply_to_comment"],
      decide: commentKind,
    },
  ],
  refused: [{ routes: [`POST ${PR}/merge`], why: merges }],
  canonical: (segments) => segments,
};
