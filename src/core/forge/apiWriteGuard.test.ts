import { describe, expect, it } from "vitest";
import type { ApiDialect, ApiRoute } from "./api";
import { parseApiRequest } from "./api";
import { guardApiWrite, MERGE_WRITE_REFUSAL } from "./apiWriteGuard";
import { ForgeError } from "./forge";
import { parseBitbucketApiRequest } from "./providers/bitbucket/api";
import { parseDataCenterApiRequest } from "./providers/bitbucket/dataCenterApi";
import { parseGitLabApiRequest } from "./providers/gitlab/api";

const route = (rest: string): ApiRoute => ({
  method: "DELETE",
  write: true,
  path: `/repos/examples/meter/${rest}`,
  rest,
  rerun: false,
  own: true,
});

// The working branch is protected with the same refusal as the default branch.
describe("guardApiWrite working branch", () => {
  it("refuses deleting the working branch and still allows another branch", async () => {
    const protect = () => Promise.resolve(["staging"]);
    const readDefault = () => Promise.resolve("main");
    await expect(
      guardApiWrite("github", route("git/refs/heads/staging"), undefined, readDefault, protect),
    ).rejects.toMatchObject({
      failure: "refused",
      message: MERGE_WRITE_REFUSAL,
    });
    await expect(
      guardApiWrite("github", route("git/refs/heads/feature"), undefined, readDefault, protect),
    ).resolves.toBeUndefined();
  });

  it("still refuses the default branch when no working branch is set", async () => {
    await expect(
      guardApiWrite("github", route("git/refs/heads/main"), undefined, () =>
        Promise.resolve("main"),
      ),
    ).rejects.toBeInstanceOf(ForgeError);
  });
});

type Call = [method: string, below: string, body?: unknown];

const PLACE: Record<ApiDialect, { project: string; route: (call: Call) => ApiRoute }> = {
  github: {
    project: "/repos/octo/meter",
    route: ([method, path]) => parseApiRequest(method, path, { owner: "octo", name: "meter" }),
  },
  gitlab: {
    project: "/projects/octo%2Fmeter",
    route: ([method, path]) => parseGitLabApiRequest(method, path, "octo/meter"),
  },
  bitbucket: {
    project: "/repositories/octo/meter",
    route: ([method, path]) =>
      parseBitbucketApiRequest(method, path, { owner: "octo", name: "meter" }),
  },
  "bitbucket-data-center": {
    project: "/rest/api/latest/projects/OCTO/repos/meter",
    route: ([method, path]) =>
      parseDataCenterApiRequest(method, path, { owner: "octo", name: "meter" }),
  },
};

/** The guard over a host's own policy, on a project whose default branch is `main` and whose working branch is `staging`. */
function judge(kind: ApiDialect, [method, below, body]: Call, source?: unknown) {
  const { project, route: routed } = PLACE[kind];
  // A path that names its own API or project another way is given whole.
  const path = /^\/(?:rest|repositories|agents|projects)(?:\/|$)/.test(below)
    ? below
    : project + below;
  return guardApiWrite(
    kind,
    routed([method, path]),
    body,
    () => Promise.resolve("main"),
    () => Promise.resolve(["staging"]),
    () => (source === undefined ? Promise.reject(new Error("404")) : Promise.resolve(source)),
  );
}

// The ask: every merge and every move of the default branch is refused, on
// each host, also through its less common routes. Each route is in the host's
// own documentation, or in GitLab's own source.
describe("a merge or a default-branch move by a less common route", () => {
  it.each<Call>([
    ["POST", "/repository/commits?branch=dial&[branch]=main", { actions: [] }],
    ["POST", "/repository/commits?branch%5B%5D=main", { branch: "dial", actions: [] }],
    ["POST", "/repository/commits?branch=main", { branch: "dial", actions: [] }],
    ["PUT", "/repository/submodules/lib%2Fdial", { branch: "main", commit_sha: "a".repeat(40) }],
    ["POST", "/repository/changelog", { branch: "main", version: "1.2.0" }],
    ["POST", "/repository/changelog", { version: "1.2.0" }],
    ["PUT", "?default_branch=dial"],
    ["PUT", "?[default_branch]=dial"],
    ["PUT", "", { mirror: true, import_url: "https://example.com/upstream.git" }],
    ["POST", "/mirror/pull"],
    ["POST", "/merge_trains/merge_requests/7", { auto_merge: true }],
    ["PUT", "/merge_requests/7/merge.json"],
    ["PUT", "/merge_requests/+7/merge"],
    ["DELETE", "/repository/branches/main.json"],
    ["DELETE", "/repository/merged_branches"],
    [
      "POST",
      "/merge_requests/7/notes",
      { body: "Ready.\n/MERGE", merge_request_diff_head_sha: "a" },
    ],
    ["POST", "/merge_requests/7/notes?body=%2Fmerge"],
    ["PUT", "/merge_requests/7", { description: "/merge" }],
    // GitLab drops every carriage return before it looks for a quick action.
    ["PUT", "/merge_requests/7", { description: "/mer\rge" }],
    // Numbered, the project may be the task's own.
    ["PUT", "/projects/42/merge_requests/7/merge"],
  ])("refuses GitLab's %s %s %j", async (method, below, body) => {
    await expect(judge("gitlab", [method, below, body])).rejects.toMatchObject({
      failure: "refused",
    });
  });

  it.each<Call>([
    ["PUT", "/repositories/1296269/pulls/7/merge"],
    ["DELETE", "/repositories/1296269/git/refs/heads/main"],
    ["PATCH", "/repositories/1296269", { default_branch: "dial" }],
    ["PUT", "/agents/repos/octo/meter/pulls/7/agent-merge", { enabled: true }],
    ["POST", "/code-scanning/alerts/3/autofix/commits", { target_ref: "refs/heads/main" }],
    ["POST", "/code-scanning/alerts/3/autofix/commits"],
    ["POST", "/deployments", { ref: "staging" }],
  ])("refuses GitHub's %s %s %j", async (method, below, body) => {
    await expect(judge("github", [method, below, body])).rejects.toMatchObject({
      failure: "refused",
    });
  });

  it.each<Call>([
    ["POST", "/pullrequests/7/merge.json"],
    ["POST", "/src?branch=main", { branch: "dial", message: "edit" }],
  ])("refuses Bitbucket's %s %s %j", async (method, below, body) => {
    await expect(judge("bitbucket", [method, below, body])).rejects.toMatchObject({
      failure: "refused",
    });
  });

  it.each<Call>([
    ["POST", "/pull-requests/7/merge.json?version=0"],
    ["PUT", "/browse/README.md?branch=main", { branch: "dial", content: "x" }],
    ["POST", "/rest/sync/latest/projects/OCTO/repos/meter", { enabled: true }],
  ])("refuses Data Center's %s %s %j", async (method, below, body) => {
    await expect(judge("bitbucket-data-center", [method, below, body])).rejects.toMatchObject({
      failure: "refused",
    });
  });

  it("refuses a semicolon in a Data Center write, which the server drops before it matches the path", () => {
    const merge = `${PLACE["bitbucket-data-center"].project}/pull-requests/7/merge;v=1`;
    expect(() => PLACE["bitbucket-data-center"].route(["POST", merge])).toThrow(/%3B/);
  });
});

describe("a write that moves the branch its pull request comes from", () => {
  const SUGGESTION = "/pull-requests/7/comments/12/apply-suggestion";
  it.each<[ApiDialect, Call, (branch: string) => unknown]>([
    ["gitlab", ["PUT", "/merge_requests/7/rebase"], (branch) => ({ source_branch: branch })],
    [
      "gitlab",
      ["POST", "/merge_requests/7/notes", { body: "/rebase" }],
      (branch) => ({ source_branch: branch }),
    ],
    [
      "bitbucket-data-center",
      ["POST", SUGGESTION, { suggestionIndex: 0 }],
      (branch) => ({ fromRef: { id: `refs/heads/${branch}` } }),
    ],
  ])("goes on %s for %j only from a branch that is not protected", async (kind, call, answer) => {
    await expect(judge(kind, call, answer("dial"))).resolves.toBeUndefined();
    for (const branch of ["main", "staging"])
      await expect(judge(kind, call, answer(branch))).rejects.toMatchObject({ failure: "refused" });
    // Unread, the branch is never guessed.
    await expect(judge(kind, call)).rejects.toMatchObject({ failure: "refused" });
  });
});

// docs/forge.md: other branches and other project operations remain available.
describe("a write that moves no protected branch", () => {
  it.each<[ApiDialect, Call]>([
    ["gitlab", ["POST", "/repository/commits?branch=dial", { actions: [] }]],
    ["gitlab", ["PUT", "/repository/submodules/lib%2Fdial", { branch: "dial" }]],
    ["gitlab", ["POST", "/repository/changelog", { branch: "dial", version: "1.2.0" }]],
    ["gitlab", ["PUT", "", { mirror: false }]],
    ["gitlab", ["PUT", "", { description: "A field meter" }]],
    // A new project has no default branch to move.
    ["gitlab", ["POST", "/projects", { name: "dial", mirror: true, default_branch: "trunk" }]],
    [
      "gitlab",
      ["POST", "/merge_requests/7/notes", { body: "The line `/merge` merges, a/merge not." }],
    ],
    ["gitlab", ["POST", "/merge_requests/7/cancel_auto_merge"]],
    ["gitlab", ["POST", "/pipeline?ref=main"]],
    ["github", ["DELETE", "/agents/repos/octo/meter/pulls/7/agent-merge"]],
    ["github", ["POST", "/git/refs", { ref: "refs/tags/v1", sha: "a".repeat(40) }]],
    ["github", ["POST", "/deployments", { ref: "main" }]],
    ["github", ["POST", "/deployments", { ref: "staging", auto_merge: false }]],
    ["github", ["POST", "/repositories/1296269/issues", { title: "Merge the dials" }]],
    [
      "github",
      ["POST", "/code-scanning/alerts/3/autofix/commits", { target_ref: "refs/heads/dial" }],
    ],
    ["bitbucket", ["POST", "/src?branch=dial", { message: "edit" }]],
    ["bitbucket-data-center", ["DELETE", "/pull-requests/7/auto-merge"]],
    [
      "bitbucket-data-center",
      ["POST", "/rest/sync/latest/projects/OCTO/repos/meter", { enabled: false }],
    ],
    ["bitbucket-data-center", ["PUT", "/browse/notes%3B1.md", { branch: "dial", content: "x" }]],
  ])("goes on %s: %j", async (kind, call) => {
    await expect(judge(kind, call)).resolves.toBeUndefined();
  });
});
