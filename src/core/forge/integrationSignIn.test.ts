import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { BITBUCKET, GITLAB } from "@shared/forges";
import { afterEach, describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  forgeHostIntegration,
  githubIntegration,
  IntegrationSettingsStore,
  IntegrationsService,
} from "../integrations";
import { GithubGatewayService } from "../orchestrator/githubGateway";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import type { Forge } from "./forge";
import { BitbucketForge } from "./providers/bitbucket/bitbucketForge";
import { DataCenterForge } from "./providers/bitbucket/dataCenterForge";
import { GitHubForge } from "./providers/github/githubForge";
import { GitLabForge } from "./providers/gitlab/gitlabForge";

/**
 * Each forge's named actions down to the request its host receives
 * (docs/integrations.md, "GitHub"), through the integrations service, the
 * gateway and the real forge over a local HTTP stand-in.
 *
 * Source: the approved plan of INA-426: "an Off action is never bypassed",
 * "Merges and default-branch moves stay refused" and "Variable lists give
 * names only".
 */

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

type Seen = { method: string; path: string; body: string; type: string };
type Place = {
  integration: string;
  host: string;
  /** What the host answers a read, by its path without the API's own prefix. */
  answers: Record<string, unknown>;
  prefix: string;
  forge: (base: string) => Forge;
  /** A project the task does not work on, whose default branch is `trunk`. */
  project: string;
  defaultBranch: string;
  commit: { action: string; path: string; body: (branch: string) => object };
  deletion: string;
  variables?: { action: string; path: string };
};

const token = async () => "sign-in-fixture-token";
const VALUE = "https://meter.example.com/internal";

const PLACES = {
  github: {
    integration: "GitHub",
    host: "github.com",
    prefix: "",
    forge: (base) =>
      new GitHubForge({ kind: "github", host: "github.com", dir: "" }, { apiBaseUrl: base, token }),
    project: "/repos/octo/meterlab",
    defaultBranch: "/repos/octo/meterlab",
    commit: {
      action: "commit_file",
      path: "/repos/octo/meterlab/contents/readings.csv",
      body: (branch) => ({ message: "Add the reading", content: "Myw0Cg==", branch }),
    },
    deletion: "delete_repository",
    variables: {
      action: "list_actions_variables",
      path: "/repos/octo/meterlab/actions/variables",
    },
    answers: {
      "/repos/octo/meterlab": { full_name: "octo/meterlab", default_branch: "trunk" },
      "/repos/octo/meterlab/actions/variables": {
        total_count: 1,
        variables: [
          {
            name: "METER_URL",
            value: VALUE,
            created_at: "2026-11-02T08:15:00Z",
            updated_at: "2026-11-02T08:15:00Z",
          },
        ],
      },
    },
  },
  gitlab: {
    integration: "GitLab",
    host: "gitlab.com",
    prefix: "/api/v4",
    forge: (base) =>
      new GitLabForge(
        { kind: "gitlab", host: "gitlab.com", dir: "" },
        { apiBaseUrl: `${base}/api/v4`, token },
      ),
    project: "/projects/field%2Fmeterlab",
    defaultBranch: "/projects/field%2Fmeterlab",
    commit: {
      action: "commit_files",
      path: "/projects/field%2Fmeterlab/repository/commits",
      body: (branch) => ({
        branch,
        commit_message: "Add the reading",
        actions: [{ action: "create", file_path: "readings.csv", content: "3,4" }],
      }),
    },
    deletion: "delete_project",
    variables: { action: "list_variable_names", path: "/projects/field%2Fmeterlab/variables" },
    answers: {
      "/projects/field%2Fmeterlab": { id: 42, default_branch: "trunk" },
      "/projects/field%2Fmeterlab/variables": [
        {
          variable_type: "env_var",
          key: "METER_URL",
          value: VALUE,
          protected: false,
          masked: false,
          raw: false,
          environment_scope: "*",
        },
      ],
    },
  },
  bitbucket: {
    integration: "Bitbucket",
    host: "bitbucket.org",
    prefix: "/2.0",
    forge: (base) =>
      new BitbucketForge(
        { kind: "bitbucket", host: "bitbucket.org", dir: "" },
        { apiBaseUrl: `${base}/2.0`, token },
      ),
    project: "/repositories/field-team/meterlab",
    defaultBranch: "/repositories/field-team/meterlab",
    commit: {
      action: "commit_files",
      path: "/repositories/field-team/meterlab/src",
      body: (branch) => ({ branch, message: "Add the reading", "readings.csv": "3,4" }),
    },
    deletion: "delete_repository",
    variables: {
      action: "list_variable_names",
      path: "/repositories/field-team/meterlab/pipelines_config/variables",
    },
    answers: {
      "/repositories/field-team/meterlab": { mainbranch: { type: "branch", name: "trunk" } },
      "/repositories/field-team/meterlab/pipelines_config/variables": {
        page: 1,
        size: 1,
        pagelen: 10,
        values: [
          {
            type: "pipeline_variable",
            uuid: "{5f1c}",
            key: "METER_URL",
            value: VALUE,
            secured: false,
          },
        ],
      },
    },
  },
  "bitbucket-data-center": {
    integration: "bitbucket.example.com",
    host: "bitbucket.example.com",
    prefix: "",
    forge: (base) =>
      new DataCenterForge(
        { kind: "bitbucket", host: "bitbucket.example.com", dir: "" },
        { serverUrl: base, token },
      ),
    project: "/rest/api/latest/projects/FLD/repos/meterlab",
    defaultBranch: "/rest/api/latest/projects/FLD/repos/meterlab/default-branch",
    commit: {
      action: "commit_files",
      path: "/rest/api/latest/projects/FLD/repos/meterlab/browse/readings.csv",
      body: (branch) => ({ branch, message: "Add the reading", content: "3,4" }),
    },
    deletion: "delete_repository",
    answers: {
      "/rest/api/latest/projects/FLD/repos/meterlab/default-branch": {
        id: "refs/heads/trunk",
        displayId: "trunk",
        type: "BRANCH",
      },
    },
  },
} satisfies Record<string, Place>;

const DIALECTS = Object.keys(PLACES) as (keyof typeof PLACES)[];

/** One signed-in host whose project is none of the task's, and the integrations service over it. */
async function connected(dialect: keyof typeof PLACES, more: Place["answers"] = {}) {
  const base: Place = PLACES[dialect];
  const place: Place = { ...base, answers: { ...base.answers, ...more } };
  const seen: Seen[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const path = (req.url ?? "").slice(place.prefix.length);
    const method = req.method ?? "";
    seen.push({ method, path, body, type: req.headers["content-type"] ?? "" });
    const known = method === "GET" ? place.answers[path.split("?")[0] ?? ""] : {};
    res.writeHead(known === undefined ? 404 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(known ?? { message: "Not Found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const db = freshDatabase();
  cleanup.push(() => {
    db.close();
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const forge = place.forge(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const dir = scratchDir("fm-integration-sign-in-");
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: "task-1",
    title: "Publish the readings",
    status: "idle",
    worktreeDir: dir,
  });
  const gateway = new GithubGatewayService({
    tasks,
    repos: new RepoRegistry(db, join(dir, "fleet")),
    forgeFor: () => forge,
    accountForge: () => forge,
    readChecks: async () => "",
    sleep: async () => {},
    now: () => 1234,
  });
  const through = dialect === "github" ? "account" : { host: place.host };
  const signIns = {
    stateOf: () => "ok" as const,
    loginOf: () => "octo",
    checkNow: async () => {},
    signOut: () => {},
  };
  const calls = {
    read: (task: string, input: Parameters<typeof gateway.read>[1]) =>
      gateway.read(task, input, through),
    write: (task: string, input: Parameters<typeof gateway.write>[1]) =>
      gateway.write(task, input, through, true),
    readAsSeat: (input: Parameters<typeof gateway.readAsSeat>[0]) =>
      gateway.readAsSeat(input, place.host),
    writeAsSeat: (input: Parameters<typeof gateway.writeAsSeat>[0]) =>
      gateway.writeAsSeat(input, place.host),
  };
  const kind = dialect === "gitlab" ? "gitlab" : "bitbucket";
  const integrations = new IntegrationsService({
    bindings: [
      dialect === "github"
        ? githubIntegration({ signIns, gateway: calls })
        : forgeHostIntegration(kind, {
            signIns: {
              ...signIns,
              presentHosts: () => [place.host],
              view: () => ({
                signIns: [
                  {
                    host: place.host,
                    name: place.host,
                    login: "octo",
                    state: "ok",
                    projects: 0,
                    since: 1,
                    server: kind === "gitlab" ? GITLAB : BITBUCKET,
                  },
                ],
                hosts: [],
                flow: null,
                ended: null,
              }),
            },
            gateway: () => calls,
          }),
    ],
    store: new IntegrationSettingsStore(join(dir, "integrations")),
  });
  const id = integrations.view().integrations[0]?.id ?? "";
  const always = (...actions: string[]) => {
    for (const action of actions) {
      integrations.configure(id, { actions: { [action]: true } });
      integrations.setRule(id, action, true);
    }
  };
  const call = (action: string, input: object) =>
    integrations
      .forTask("task-1")
      .call(place.integration, action, input, undefined, "Publish the readings.");
  const changes = () => seen.filter(({ method }) => method !== "GET");
  return { place, gateway, integrations, id, always, call, seen, changes, dir };
}

describe("a commit through a sign-in that belongs to no project", () => {
  it.each(DIALECTS)(
    "reaches a side branch, and never the project's own default branch, on %s",
    async (dialect) => {
      const { place, always, call, changes, seen } = await connected(dialect);
      always(place.commit.action);
      const { path, body } = place.commit;
      const send = (branch: string) =>
        call(place.commit.action, { path, body: JSON.stringify(body(branch)) });

      const refused = await send("trunk");
      expect(refused).toMatchObject({
        refused: "refused",
        text: expect.stringContaining("requires the merge card"),
      });
      expect(changes()).toEqual([]);
      expect(seen.map((request) => request.path.split("?")[0])).toEqual([place.defaultBranch]);

      expect((await send("readings")).refused).toBeUndefined();
      expect(changes()).toHaveLength(1);
      expect(changes()[0]?.body).toContain("Add the reading");
    },
  );

  it.each(["bitbucket", "bitbucket-data-center"] as const)(
    "goes to %s as a form, the only way it takes one",
    async (dialect) => {
      const { place, always, call, changes } = await connected(dialect);
      always(place.commit.action);
      const body = JSON.stringify(place.commit.body("readings"));
      await call(place.commit.action, { path: place.commit.path, body });
      const [sent] = changes();
      expect(sent?.type).toMatch(/^multipart\/form-data; boundary=/);
      expect(sent?.body).toMatch(/name="branch"\r\n\r\nreadings\r\n/);
    },
  );
});

describe("an action that is Off", () => {
  it.each(DIALECTS)(
    "is reached by no other name on %s, though every other action is Always allowed",
    async (dialect) => {
      const { place, integrations, id, always, call, seen } = await connected(dialect);
      const rows = integrations.view().integrations[0]?.actions ?? [];
      always(...rows.map(({ name }) => name).filter((name) => name !== place.deletion));
      const removal = { method: "DELETE", path: place.project };
      for (const { name, effect } of rows) {
        if (effect !== "reads") expect((await call(name, removal)).refused, name).toBeDefined();
      }
      expect((await call("write", removal)).refused).toBe("refused");
      expect(seen.filter(({ method }) => method !== "GET")).toEqual([]);

      integrations.configure(id, { actions: { [place.deletion]: true } });
      integrations.setRule(id, place.deletion, true);
      expect((await call(place.deletion, removal)).refused).toBeUndefined();
      expect(seen.at(-1)).toMatchObject({ method: "DELETE", path: place.project });
    },
  );

  // Each request would take a file out of the project under an action that adds files.
  it.each([
    [
      "gitlab",
      "commit_files",
      "/repository/commits?actions[][action]=delete&actions[][file_path]=readings.csv",
      { branch: "readings", commit_message: "Drop" },
      "Give actions as a list in the JSON body",
    ],
    [
      "gitlab",
      "commit_files",
      "/repository/commits?[actions][][action]=delete&[actions][][file_path]=readings.csv",
      { branch: "readings", commit_message: "Drop" },
      "Write [actions][][action] in the path as a plain field name",
    ],
    [
      "github",
      "commit_file",
      "/git/trees",
      { tree: [{ path: "README.md", mode: "100644", type: "blob", content: "Meters" }] },
      "Send base_tree in the body",
    ],
    [
      "github",
      "commit_file",
      "/git/trees?base_tree=9fb037999f264ba9a7fc6274d15fa3ae2ab98312",
      { tree: [{ path: "README.md", mode: "100644", type: "blob", content: "Meters" }] },
      "Send base_tree in the body",
    ],
  ] as const)(
    "as delete_file starts is not reached on %s by %s at %s",
    async (dialect, action, rest, fields, why) => {
      const { place, integrations, always, call, seen } = await connected(dialect);
      const rows = integrations.view().integrations[0]?.actions ?? [];
      expect(rows.find(({ name }) => name === "delete_file")?.enabled).toBe(false);
      const writes = rows.filter(({ effect }) => effect !== "reads").map(({ name }) => name);
      always(...writes.filter((name) => name !== "delete_file"));
      const removal = { method: "POST", path: place.project + rest, body: JSON.stringify(fields) };
      expect((await call(action, removal)).text).toContain(why);
      for (const name of [...writes, "write"])
        expect((await call(name, removal)).refused, name).toBeDefined();
      expect(seen).toEqual([]);
    },
  );

  it("leaves a project's own write tool no way to delete the project", async () => {
    const { place, gateway, changes } = await connected("gitlab");
    const removal = {
      method: "DELETE" as const,
      path: place.project,
      deletesProject: true as const,
    };
    const answer = await gateway.write("task-1", removal, { host: place.host });
    expect(answer).toContain("Deleting the project itself is not available");
    expect(changes()).toEqual([]);
  });
});

describe("an edit of a pull request that names its reviewers", () => {
  it("sends nothing and says so when the pull request cannot be read first", async () => {
    const { place, always, call, changes } = await connected("bitbucket-data-center", {
      // Past the gateway's 256 KiB read limit, which it answers in plain words.
      "/rest/api/latest/projects/FLD/repos/meterlab/pull-requests/3": {
        id: 3,
        description: "reading ".repeat(40_000),
      },
    });
    always("edit_pull_request");
    const answer = await call("edit_pull_request", {
      path: `${place.project}/pull-requests/3`,
      body: JSON.stringify({ version: 4, title: "Add", description: "", reviewers: [] }),
    });
    expect(answer.text).toContain("The pull request could not be read first, so nothing was sent.");
    expect(changes()).toEqual([]);
  });
});

describe("a list of variables", () => {
  it.each(["github", "gitlab", "bitbucket"] as const)("gives names only on %s", async (dialect) => {
    const { always, call, place } = await connected(dialect);
    const { action, path } = place.variables!;
    always(action);
    for (const name of [action, "read"]) {
      const { text, refused } = await call(name, { path });
      expect(refused).toBeUndefined();
      expect(text).toContain("METER_URL");
      expect(text).not.toContain(VALUE);
    }
  });
});

describe("a file for a repository's Downloads", () => {
  it("is sent from the task's working copy by its own action", async () => {
    const { place, always, call, changes, dir } = await connected("bitbucket");
    const file = "build/readings.csv";
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), "3,4\n");
    always("upload_download");
    const answer = await call("upload_download", { path: `${place.project}/downloads`, file });
    expect(answer.refused).toBeUndefined();
    expect(changes()).toHaveLength(1);
    expect(changes()[0]?.body).toContain('filename="readings.csv"');
  });
});
