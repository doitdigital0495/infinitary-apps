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

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "inf-clickup-"));
    clock = Date.UTC(2026, 11, 18, 9, 0, 0);
    seen = [];
    limitNext = undefined;
    acceptToken = "pk_secret_token_1";
    taskList = "901";
    teams = [{ id: "42", name: "Acme" }];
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

  function setup() {
    const secrets = integrationKeys();
    const slept: number[] = [];
    const binding = clickupIntegration({
      root,
      keys: secrets.keys,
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
    return { secrets, service, slept };
  }
  const firstmate = { kind: "firstmate" } as const;
  /** Every action starts at Asks you; these tests press Always allow on each. */
  function allowAll(service: IntegrationsService) {
    for (const row of service.view().integrations.filter((entry) => entry.kind === "clickup"))
      for (const action of ["read", "change", "comment"]) service.setRule(row.id, action, true);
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

  it("forgets the token when the last row is removed", async () => {
    const { secrets, service } = setup();
    const view = await service.clickup.connect(Buffer.from(acceptToken));
    const id = view.integrations.find((row) => row.kind === "clickup")?.id ?? "";
    await service.remove(id);
    expect(await secrets.entries()).toHaveLength(0);
  });
});
