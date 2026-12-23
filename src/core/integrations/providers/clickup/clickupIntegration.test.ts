import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLICKUP_DATA_FENCE, CLICKUP_DATA_KEPT } from "@shared/clickup";
import { fencedSpans } from "@shared/outsideData";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { IntegrationsService } from "../../service";
import { IntegrationSettingsStore } from "../../store";
import { clickupIntegration } from "./clickupIntegration";

/**
 * INA-236 (the captain's brief): a ClickUp row for each workspace, the token kept hidden in
 * Secrets, answers fenced and kept, reads that wait out a rate limit, writes sent once and
 * never retried, and no route that deletes. Real Secrets custody over a local stand-in
 * server shaped like ClickUp's v2 answers.
 */

type Seen = { method: string; url: string; auth?: string; body: string };

describe("ClickUp integration over a stand-in ClickUp with real Secrets custody", () => {
  let root: string;
  let server: ReturnType<typeof createServer>;
  let baseUrl: string;
  let clock: number;
  let seen: Seen[];
  let limitNext: { method: string; prefix: string; times: number } | undefined;
  let acceptToken: string;
  let taskList: string;
  let teams: { id: string; name: string }[];
  /** What the stand-in does to the task route: a status for a write, a 401 for a read, or a dropped connection. */
  let taskFault: {
    put?: number;
    getDenied?: boolean;
    readDenied?: boolean;
    dropPut?: boolean;
    dropTaskGet?: boolean;
    dropRead?: boolean;
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "inf-clickup-"));
    clock = Date.UTC(2026, 11, 18, 9, 0, 0);
    seen = [];
    limitNext = undefined;
    acceptToken = "pk_secret_token_1";
    taskList = "901";
    teams = [{ id: "42", name: "Acme" }];
    taskFault = {};
    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const url = req.url ?? "";
      seen.push({
        method: req.method ?? "",
        url,
        auth: req.headers.authorization,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "Content-Type": "application/json", ...headers });
        res.end(JSON.stringify(body));
      };
      if (req.headers.authorization !== acceptToken)
        return reply(401, { err: "Token invalid", ECODE: "OAUTH_019" });
      if (limitNext && req.method === limitNext.method && url.startsWith(limitNext.prefix)) {
        if (limitNext.times-- > 0)
          return reply(
            429,
            { err: "Rate limit reached", ECODE: "APP_001" },
            {
              "X-RateLimit-Reset": String(Math.floor(clock / 1000) + 1),
            },
          );
      }
      if (taskFault.dropRead && url.startsWith("/api/v2/list/901/task"))
        return req.socket.destroy();
      if (taskFault.dropTaskGet && req.method === "GET" && url === "/api/v2/task/abc")
        return req.socket.destroy();
      if (taskFault.dropPut && req.method === "PUT") return req.socket.destroy();
      if (taskFault.put && req.method === "PUT") return reply(taskFault.put, { err: "Boom" });
      if (taskFault.readDenied && url.startsWith("/api/v2/list/901/task"))
        return reply(401, { err: "Team not authorized", ECODE: "OAUTH_027" });
      if (taskFault.getDenied && url === "/api/v2/task/abc")
        return reply(401, { err: "Team not authorized", ECODE: "OAUTH_027" });
      if (url === "/api/v2/user") return reply(200, { user: { id: 7, username: "Sam" } });
      if (url === "/api/v2/team") return reply(200, { teams });
      if (url === "/api/v2/task/abc") return reply(200, { id: "abc", list: { id: taskList } });
      if (url.startsWith("/api/v2/list/901/task") && req.method === "GET")
        return reply(200, { tasks: [{ id: "abc", name: "Write docs" }] });
      if (url === "/api/v2/task/abc/comment" && req.method === "POST")
        return reply(200, { id: "c1" });
      if (url === "/api/v2/task/abc" && req.method === "PUT") return reply(200, { id: "abc" });
      return reply(404, { err: "Route not found", ECODE: "APP_002" });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    rmSync(root, { recursive: true, force: true });
  });

  function setup(held: string[] = []) {
    const secrets = integrationKeys();
    let offered = true;
    let forgetFails = false;
    let locked = false;
    const keys = new Proxy(secrets.keys, {
      get(target, prop) {
        if (prop === "shown") return () => offered && target.shown();
        if (prop === "use" && locked) return async () => ({ state: "unavailable" });
        if (prop === "forgetHidden" && forgetFails) return async () => false;
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const slept: number[] = [];
    const binding = clickupIntegration({
      root,
      keys,
      namesHeld: () => held,
      baseUrl,
      allowLoopbackBaseUrl: true,
      now: () => clock,
      changed: () => {},
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    const service = new IntegrationsService({
      bindings: [binding],
      store: new IntegrationSettingsStore(root),
      now: () => clock,
    });
    return {
      secrets,
      service,
      slept,
      hideSecrets: () => (offered = false),
      lockSecrets: () => (locked = true),
      failForgetting: () => (forgetFails = true),
      forgetWorks: () => (forgetFails = false),
    };
  }
  const firstmate = { kind: "firstmate" } as const;
  /** Every action these tests reach starts at Asks you; they press Always allow on each. */
  function allowAll(service: IntegrationsService) {
    for (const row of service.view().integrations.filter((entry) => entry.kind === "clickup"))
      for (const action of row.actions)
        if (!action.startsOff) service.setRule(row.id, action.name, true);
  }

  it("checks the token, keeps it hidden, and adds one row per workspace with numbered names", async () => {
    teams = [
      { id: "42", name: "Acme" },
      { id: "43", name: "Beta" },
    ];
    const { secrets, service } = setup();
    const view = await service.clickup.connect(Buffer.from(acceptToken));
    const rows = view.integrations.filter((row) => row.kind === "clickup");
    expect(rows.map((row) => row.name)).toEqual(["ClickUp", "ClickUp 2"]);
    expect(rows.map((row) => row.clickup?.workspace)).toEqual(["Acme", "Beta"]);
    const entries = await secrets.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.discoverable).toBe(false);
    expect(readFileSync(join(root, "clickup.json"), "utf8")).not.toContain(acceptToken);
    expect(seen.map((request) => request.url)).toEqual(["/api/v2/user", "/api/v2/team"]);
  });

  it("creates nothing and keeps no token when ClickUp rejects it", async () => {
    const { secrets, service } = setup();
    await expect(service.clickup.connect(Buffer.from("pk_wrong"))).rejects.toThrow();
    expect(service.view().integrations.filter((row) => row.kind === "clickup")).toHaveLength(0);
    expect(await secrets.entries()).toHaveLength(0);
  });

  it("fences a read's answer and declares how long it is kept", async () => {
    const { service } = setup();
    await service.clickup.connect(Buffer.from(acceptToken));
    allowAll(service);
    expect(service.kept()).toEqual([{ label: CLICKUP_DATA_FENCE, ...CLICKUP_DATA_KEPT }]);
    const answer = await service.call(firstmate, "ClickUp", "read", { path: "/v2/list/901/task" });
    const spans = fencedSpans(answer.text);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.label).toBe(CLICKUP_DATA_FENCE);
    expect(JSON.parse(spans[0]?.words ?? "{}").tasks[0].name).toBe("Write docs");
  });

  it("waits out a rate limit on a read and tries again", async () => {
    const { service, slept } = setup();
    await service.clickup.connect(Buffer.from(acceptToken));
    allowAll(service);
    limitNext = { method: "GET", prefix: "/api/v2/list/901/task", times: 1 };
    const answer = await service.call(firstmate, "ClickUp", "read", { path: "/v2/list/901/task" });
    expect(answer.refused).toBeFalsy();
    // The reset is one second away; the wait adds a 250 ms margin.
    expect(slept).toEqual([1250]);
    expect(seen.filter((request) => request.url.startsWith("/api/v2/list/901/task"))).toHaveLength(
      2,
    );
  });

  it("sends a write once and never retries it on a rate limit", async () => {
    const { service, slept } = setup();
    await service.clickup.connect(Buffer.from(acceptToken));
    allowAll(service);
    limitNext = { method: "POST", prefix: "/api/v2/task/abc/comment", times: 5 };
    const answer = await service.call(firstmate, "ClickUp", "comment", {
      path: "/v2/task/abc/comment",
      body: { comment_text: "Done" },
      list_id: "901",
    });
    expect(answer.refused).toBeTruthy();
    expect(slept).toEqual([]);
    expect(
      seen.filter((request) => request.method === "POST" && request.url.endsWith("/comment")),
    ).toHaveLength(1);
  });

  it("refuses a change to a task that is not in the List it was asked under, sending nothing", async () => {
    const { service } = setup();
    await service.clickup.connect(Buffer.from(acceptToken));
    allowAll(service);
    taskList = "555";
    seen.length = 0;
    const answer = await service.call(firstmate, "ClickUp", "change", {
      method: "PUT",
      path: "/v2/task/abc",
      body: { archived: true },
      list_id: "901",
    });
    expect(answer.refused).toBeTruthy();
    expect(answer.text).toContain("not in List 901");
    expect(seen.map((request) => `${request.method} ${request.url}`)).toEqual([
      "GET /api/v2/task/abc",
    ]);
  });

  it("changes a task in the List it was asked under", async () => {
    const { service } = setup();
    await service.clickup.connect(Buffer.from(acceptToken));
    allowAll(service);
    const answer = await service.call(firstmate, "ClickUp", "change", {
      method: "PUT",
      path: "/v2/task/abc",
      body: { archived: true },
      list_id: "901",
    });
    expect(answer.refused).toBeFalsy();
    expect(seen.at(-1)).toMatchObject({ method: "PUT", url: "/api/v2/task/abc" });
  });

  it("rejects a delete of a task before anything is sent", async () => {
    const { service } = setup();
    await service.clickup.connect(Buffer.from(acceptToken));
    allowAll(service);
    seen.length = 0;
    const answer = await service.call(firstmate, "ClickUp", "change", {
      method: "DELETE",
      path: "/v2/task/abc",
      list_id: "901",
    });
    expect(answer.refused).toBe("invalid");
    expect(seen).toHaveLength(0);
  });

  it("marks the connection as needing a new token when ClickUp stops accepting it", async () => {
    const { service } = setup();
    await service.clickup.connect(Buffer.from(acceptToken));
    allowAll(service);
    acceptToken = "pk_rotated";
    const answer = await service.call(firstmate, "ClickUp", "read", { path: "/v2/user" });
    expect(answer.refused).toBeTruthy();
    expect(service.view().integrations.find((row) => row.kind === "clickup")?.health).toBe(
      "needs_reauth",
    );
  });

  const change = {
    method: "PUT",
    path: "/v2/task/abc",
    body: { archived: true },
    list_id: "901",
  } as const;
  const connected = async (held?: string[]) => {
    const made = setup(held);
    await made.service.clickup.connect(Buffer.from(acceptToken));
    allowAll(made.service);
    return made;
  };
  const clickupRows = (service: IntegrationsService) =>
    service.view().integrations.filter((row) => row.kind === "clickup");

  it("calls a write that ClickUp answered with a server error an unknown outcome", async () => {
    const { service } = await connected();
    taskFault = { put: 502 };
    const answer = await service.call(firstmate, "ClickUp", "change", change);
    expect(answer.text).toContain("unknown outcome");
    expect(answer.text).not.toContain("nothing was changed");
  });

  it("still refuses a write that ClickUp answered with a client error, as nothing changed", async () => {
    const { service } = await connected();
    taskFault = { put: 400 };
    const answer = await service.call(firstmate, "ClickUp", "change", change);
    expect(answer.text).toContain("nothing was changed");
    expect(answer.text).not.toContain("unknown outcome");
  });

  it("calls a write whose connection dropped an unknown outcome", async () => {
    const { service } = await connected();
    taskFault = { dropPut: true };
    expect((await service.call(firstmate, "ClickUp", "change", change)).text).toContain(
      "unknown outcome",
    );
  });

  it("says ClickUp could not be reached for a read that got no answer, not that Secrets is locked", async () => {
    const { service } = await connected();
    taskFault = { dropRead: true };
    const answer = await service.call(firstmate, "ClickUp", "read", { path: "/v2/list/901/task" });
    expect(answer.text).toContain("could not be reached");
    expect(answer.text).not.toContain("Secrets");
  });

  it("reports a write as refused, not unknown, when Secrets is not offered and nothing left", async () => {
    const { service, hideSecrets } = await connected();
    hideSecrets();
    seen.length = 0;
    const answer = await service.call(firstmate, "ClickUp", "change", change);
    expect(answer.refused).toBeTruthy();
    expect(answer.text).not.toContain("unknown outcome");
    expect(answer.text).not.toContain("status");
    expect(seen).toHaveLength(0);
  });

  it("says ClickUp could not be reached when the List check before a task change gets no answer", async () => {
    const { service } = await connected();
    taskFault = { dropTaskGet: true };
    seen.length = 0;
    const answer = await service.call(firstmate, "ClickUp", "change", change);
    expect(answer.refused).toBeTruthy();
    expect(answer.text).toContain("could not be reached");
    expect(answer.text).not.toContain("status none");
    expect(seen.some((request) => request.method === "PUT")).toBe(false);
  });

  it("names Secrets, and sends nothing, when Secrets cannot be used before a task change's List check", async () => {
    const { service, lockSecrets } = await connected();
    lockSecrets();
    seen.length = 0;
    const answer = await service.call(firstmate, "ClickUp", "change", change);
    expect(answer.refused).toBeTruthy();
    expect(answer.text).toContain("Secrets");
    expect(answer.text).not.toContain("unknown outcome");
    expect(seen).toHaveLength(0);
  });

  it("keeps rows signed in when a 401 only means this token cannot see an item", async () => {
    const { service } = await connected();
    taskFault = { getDenied: true };
    const answer = await service.call(firstmate, "ClickUp", "change", change);
    expect(answer.refused).toBeTruthy();
    expect(answer.text).not.toContain("did not accept this token");
    expect(clickupRows(service)[0]?.health).toBe("ok");
  });

  it("keeps rows signed in when a read's 401 only means this token cannot see the item", async () => {
    const { service } = await connected();
    taskFault = { readDenied: true };
    const answer = await service.call(firstmate, "ClickUp", "read", { path: "/v2/list/901/task" });
    expect(answer.refused).toBeTruthy();
    expect(clickupRows(service)[0]?.health).toBe("ok");
  });

  it("shows Sign in again for a workspace the replacement token cannot reach, and keeps it so", async () => {
    teams = [
      { id: "42", name: "Acme" },
      { id: "43", name: "Beta" },
    ];
    const { service } = await connected();
    acceptToken = "pk_second_token";
    teams = [{ id: "42", name: "Acme" }];
    await service.clickup.connect(Buffer.from(acceptToken));
    expect(clickupRows(service).map((row) => row.health)).toEqual(["ok", "needs_reauth"]);
    allowAll(service);
    await service.call(firstmate, "ClickUp", "read", { path: "/v2/list/901/task" });
    await service.check(clickupRows(service)[0]?.id ?? "");
    expect(clickupRows(service).map((row) => row.health)).toEqual(["ok", "needs_reauth"]);
  });

  it("gives a new row the number when another connection already holds the name ClickUp", async () => {
    const { service } = setup(["ClickUp"]);
    await service.clickup.connect(Buffer.from(acceptToken));
    expect(clickupRows(service).map((row) => row.name)).toEqual(["ClickUp 2"]);
  });

  it("forgets the old token when another is connected, and the last one when the last row is removed", async () => {
    const { secrets, service } = await connected();
    acceptToken = "pk_second_token";
    await service.clickup.connect(Buffer.from(acceptToken));
    expect(await secrets.entries()).toHaveLength(1);
    for (const row of clickupRows(service)) await service.remove(row.id);
    expect(await secrets.entries()).toHaveLength(0);
  });

  it("keeps a token that would not forget recorded with no rows, and forgets it at the next connection", async () => {
    const { secrets, service, failForgetting, forgetWorks } = await connected();
    failForgetting();
    for (const row of clickupRows(service)) await service.remove(row.id);
    expect(clickupRows(service)).toHaveLength(0);
    expect(await secrets.entries()).toHaveLength(1);
    forgetWorks();
    acceptToken = "pk_second_token";
    await service.clickup.connect(Buffer.from(acceptToken));
    expect(await secrets.entries()).toHaveLength(1);
    for (const row of clickupRows(service)) await service.remove(row.id);
    expect(await secrets.entries()).toHaveLength(0);
  });

  it("forgets the token when the last row is removed", async () => {
    const { secrets, service } = setup();
    const view = await service.clickup.connect(Buffer.from(acceptToken));
    const id = view.integrations.find((row) => row.kind === "clickup")?.id ?? "";
    await service.remove(id);
    expect(await secrets.entries()).toHaveLength(0);
  });
});
