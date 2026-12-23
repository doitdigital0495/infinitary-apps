import { commentKind, pullRequestEdit } from "./bitbucketRoutes";
import {
  type Decide,
  type Fields,
  type ForgeRoutes,
  type Meaning,
  merges,
  settingsKeeping,
} from "./routes";

/**
 * Bitbucket Data Center's paths name an API and its version first. The table
 * spells every version `latest`, and a person's own project
 * (`/users/{slug}/repos`) as the project it is.
 */
const API = "/rest/api/latest";
const under = (api: string) => `/rest/${api}/latest/projects/{key}/repos/{slug}`;
const R = under("api");
const PR = `${R}/pull-requests/{id}`;

/** A reviewer's own word on a pull request: approved, needs work, or neither. */
function reviewAction(field: string): (fields: Fields) => Meaning {
  return (fields) => {
    const status = fields.get(field);
    if (status === "NEEDS_WORK") return { action: "request_changes" };
    if (status === "APPROVED" || status === "UNAPPROVED") return { action: "approve_pull_request" };
    // i18n-exempt: words served to the crew, which stay English
    return { refused: `Name ${field}: APPROVED, UNAPPROVED or NEEDS_WORK.` };
  };
}

/** A server clears whatever an edit leaves out, so an edit names all it could clear. */
const wholePullRequest: Decide = (fields, call) =>
  ["version", "title", "description", "reviewers"].every((name) => fields.has(name))
    ? pullRequestEdit(fields, call)
    : {
        // i18n-exempt: words served to the crew, which stay English
        refused:
          "Send version, title, description and reviewers together, each as it is now except what you change: the server clears what is left out.",
      };

/** Bitbucket Data Center's routes (docs/integrations.md, "Bitbucket"). */
// i18n-exempt: a host's REST routes, and refusals served to the crew
export const DATA_CENTER_ROUTES: ForgeRoutes = {
  own: {
    get_repository: [`GET ${R}`],
    list_branches: [`GET ${R}/branches`],
    get_branch: [
      `GET ${R}/branches/default`,
      `GET ${R}/default-branch`,
      `GET ${under("branch-utils")}/branches/info/{commit}`,
    ],
    list_commits: [`GET ${R}/commits`],
    get_commit: [
      `GET ${R}/commits/{commit}`,
      `GET ${R}/commits/{commit}/changes`,
      `GET ${R}/commits/{commit}/diff`,
      `GET ${R}/commits/{commit}/diff/{path...}`,
      `GET ${R}/commits/{commit}/comments`,
    ],
    compare_commits: [
      `GET ${R}/compare/commits`,
      `GET ${R}/compare/changes`,
      `GET ${R}/compare/diff`,
      `GET ${R}/compare/diff/{path...}`,
      `GET ${R}/commits/{commit}/merge-base`,
    ],
    read_file: [`GET ${R}/browse/{path...}`, `GET ${R}/raw/{path...}`],
    list_files: [`GET ${R}/browse`, `GET ${R}/files`, `GET ${R}/files/{path...}`],
    list_tags: [`GET ${R}/tags`, `GET ${R}/tags/{tag...}`],
    create_repository: [`POST ${API}/projects/{key}/repos`, `POST ${R}`],
    update_repository_settings: [
      `POST ${R}/settings/{setting...}`,
      `PUT ${R}/settings/{setting...}`,
    ],
    create_branch: [`POST ${R}/branches`, `POST ${under("branch-utils")}/branches`],
    commit_files: [`PUT ${R}/browse/{path...}`],
    delete_branch: [`DELETE ${under("branch-utils")}/branches`, `DELETE ${R}/branches`],
    delete_repository: [`DELETE ${R}`],
    list_pull_requests: [
      `GET ${R}/pull-requests`,
      `GET ${API}/dashboard/pull-requests`,
      `GET ${API}/inbox/pull-requests`,
      `GET ${R}/commits/{commit}/pull-requests`,
    ],
    get_pull_request: [
      `GET ${PR}`,
      `GET ${PR}/commits`,
      `GET ${PR}/merge`,
      `GET ${PR}/participants`,
      `GET ${PR}/participants/{user}`,
    ],
    list_pull_request_files: [`GET ${PR}/changes`, `GET ${PR}/diff`, `GET ${PR}/diff/{path...}`],
    list_pull_request_comments: [
      `GET ${PR}/activities`,
      `GET ${PR}/comments`,
      `GET ${PR}/comments/{comment}`,
      `GET ${PR}/blocker-comments`,
      `GET ${PR}/blocker-comments/{comment}`,
      `GET ${PR}/review`,
    ],
    list_build_statuses: [
      "GET /rest/build-status/latest/commits/{commit}",
      "GET /rest/build-status/latest/commits/stats/{commit}",
      `GET ${R}/commits/{commit}/builds`,
    ],
    create_pull_request: [`POST ${R}/pull-requests`],
    decline_pull_request: [`POST ${PR}/decline`],
    request_reviewers: [
      `POST ${PR}/participants`,
      `DELETE ${PR}/participants`,
      `DELETE ${PR}/participants/{user}`,
    ],
    approve_pull_request: [`POST ${PR}/approve`, `DELETE ${PR}/approve`],
    delete_comment: [
      `DELETE ${PR}/comments/{comment}`,
      `DELETE ${PR}/blocker-comments/{comment}`,
      `DELETE ${R}/commits/{commit}/comments/{comment}`,
    ],
    get_me: [`GET ${API}/users/{user}`],
    list_workspaces: [`GET ${API}/projects`, `GET ${API}/projects/{key}`],
    list_webhooks: [`GET ${R}/webhooks`, `GET ${R}/webhooks/{hook}`],
    list_branch_restrictions: [
      `GET ${under("branch-permissions")}/restrictions`,
      `GET ${under("branch-permissions")}/restrictions/{restriction}`,
      "GET /rest/branch-permissions/latest/projects/{key}/restrictions",
      "GET /rest/branch-permissions/latest/projects/{key}/restrictions/{restriction}",
    ],
    change_branch_restrictions: [
      `POST ${under("branch-permissions")}/restrictions`,
      `DELETE ${under("branch-permissions")}/restrictions/{restriction}`,
      "POST /rest/branch-permissions/latest/projects/{key}/restrictions",
      "DELETE /rest/branch-permissions/latest/projects/{key}/restrictions/{restriction}",
    ],
  },
  shared: [
    {
      routes: [`PUT ${R}`],
      may: ["update_repository_settings"],
      decide: settingsKeeping("defaultBranch"),
    },
    {
      routes: [
        `GET ${API}/repos`,
        `GET ${API}/projects/{key}/repos`,
        `GET ${API}/profile/recent/repos`,
      ],
      may: ["list_repositories", "search_repositories"],
      decide: (fields) => ({
        action: fields.has("name") ? "search_repositories" : "list_repositories",
      }),
    },
    {
      routes: [`PUT ${PR}`],
      may: ["edit_pull_request", "request_reviewers"],
      decide: wholePullRequest,
    },
    {
      routes: [`POST ${PR}/comments`, `POST ${PR}/blocker-comments`],
      may: ["comment_on_pull_request", "reply_to_comment"],
      decide: commentKind,
    },
    {
      routes: [`PUT ${PR}/participants/{user}`],
      may: ["approve_pull_request", "request_changes"],
      decide: reviewAction("status"),
    },
    {
      routes: [`PUT ${PR}/review`],
      may: ["approve_pull_request", "request_changes"],
      decide: reviewAction("participantStatus"),
    },
  ],
  refused: [
    {
      routes: [
        `POST ${PR}/merge`,
        `PUT ${R}/default-branch`,
        `PUT ${R}/branches/default`,
        `POST ${PR}/auto-merge`,
        `PUT ${PR}/auto-merge`,
        `POST ${under("git")}/pull-requests/{id}/rebase`,
        `POST ${under("sync")}/synchronize`,
        `POST ${under("sync")}`,
      ],
      why: merges,
    },
  ],
  canonical: (segments) => {
    // A server drops what follows a `;` before it matches a path, so one would hide the route.
    if (segments.some((segment) => segment.includes(";")))
      // i18n-exempt: words served to the crew, which stay English
      return { refused: "The path holds a ; which the server reads apart. Leave it out." };
    const [rest = "", api = "", version, root = "", owner = "", repos = "", ...under_] = segments;
    if (rest.toLowerCase() !== "rest" || version === undefined)
      // i18n-exempt: words served to the crew, which stay English
      return { refused: "Give a path that starts with /rest/, such as /rest/api/latest/repos." };
    const personal = root.toLowerCase() === "users" && repos.toLowerCase() === "repos";
    return [
      "rest",
      api,
      "latest",
      ...(personal ? ["projects", `~${owner}`, repos, ...under_] : segments.slice(3)),
    ];
  },
};
