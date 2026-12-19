import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { disposableCustody } from "../../../../../tests/helpers/disposableCustody";
import {
  type EboekhoudenStandIn,
  startEboekhoudenStandIn,
} from "../../../../../tests/helpers/eboekhoudenStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { ProtectedSecrets } from "../../../secrets/protected";
import { SecretsSettings } from "../../../secrets/settings";
import { IntegrationOutcomeUnknown } from "../../binding";
import type { IntegrationKeys } from "../../secrets";
import { eboekhoudenActions } from "./actions";
import { EBOEKHOUDEN_ROUTE_COUNT, isAllowedEboekhoudenRoute } from "./broker";
import { eboekhoudenIntegration } from "./eboekhoudenIntegration";
import { EBOEKHOUDEN_BODIES, EBOEKHOUDEN_RESOURCES } from "./openapi";

// Intent: the built-in e-Boekhouden kind - a hidden API token used only by a signIn broker that
// exchanges it for a session inside the protected owner, one row per administration, reads and
// checked changes on the fixed OpenAPI routes, a delete that starts off, a write with no clear
// answer never retried, and the token never in an answer.

const API_TOKEN = "eb_invented_api_token_value";
const caller = { kind: "firstmate" } as const;

const standIns: EboekhoudenStandIn[] = [];
afterEach(async () => {
  await Promise.all(standIns.splice(0).map((standIn) => standIn.close()));
});

async function harness(options: { expiresIn?: number } = {}) {
  const standIn = await startEboekhoudenStandIn({ apiToken: API_TOKEN });
  if (options.expiresIn !== undefined) standIn.expiresIn = options.expiresIn;
  standIns.push(standIn);
  const dir = scratchDir("eboekhouden-integration-");
  const secrets = new SecretsSettings({
    recovery: {
      chooseSave: async () => async () => "saved",
      chooseRestore: async () => undefined,
    },
    open: (initialize) =>
      ProtectedSecrets.open({
        dir: join(dir, "secrets"),
        custody: disposableCustody(),
        authentication: { available: async () => true, confirm: async () => true },
        environment: hostEnv,
        initialize,
      }),
    raise: () => {},
    withdraw: () => {},
    changed: () => {},
  });
  const keys: IntegrationKeys = {
    shown: () => true,
    reference: (label) => secrets.reference(label),
    keepHidden: (input) => secrets.keepHidden(input),
    programKeys: () => secrets.programKeys(),
    forgetHidden: (ref) => secrets.forgetHidden(ref),
    registerBroker: (broker) => secrets.registerBroker(broker),
    use: (input) => secrets.use(input),
  };
  let clock = 1_800_000_000_000;
  const binding = eboekhoudenIntegration({
    root: join(dir, "integrations"),
    keys,
    baseUrl: standIn.url,
    allowLoopbackBaseUrl: true,
    changed: () => {},
    now: () => clock,
  });
  const connect = (token = API_TOKEN, replace?: string, taken: string[] = []) =>
    binding.connect(Buffer.from(token), (name) => !taken.includes(name), replace);
  return { binding, standIn, connect, advance: (ms: number) => (clock += ms) };
}

describe("eboekhoudenIntegration", () => {
  it("connects one row per token, names it by the administration, and refuses a second connection to it", async () => {
    const { binding, connect, standIn } = await harness();
    expect(await connect()).toEqual({ id: "eboekhouden" });
    const [row] = binding.connections();
    expect(row?.name).toBe("e-Boekhouden");
    expect(row?.accountIdentity).toBe(standIn.administration.guid);
    expect(row?.account).toContain("Invented Boekhouding BV");
    expect(row?.health).toBe("ok");
    expect(row?.actions.map((action) => action.name)).toEqual(["read", "change", "remove"]);
    await expect(connect()).rejects.toThrow();
    expect(binding.connections()).toHaveLength(1);
  });

  it("refuses a wrong token without keeping a row", async () => {
    const { binding, connect } = await harness();
    await expect(connect("eb_invented_wrong_token")).rejects.toThrow();
    expect(binding.connections()).toHaveLength(0);
  });

  it("starts remove off and asks before change", async () => {
    const actions = eboekhoudenActions();
    expect(actions.find((action) => action.name === "remove")).toMatchObject({
      effect: "changes",
      startsOff: true,
      noLasting: true,
    });
    expect(actions.find((action) => action.name === "change")?.effect).toBe("changes");
    expect(actions.find((action) => action.name === "read")?.effect).toBe("reads");
  });

  it("reads through a session and sends the API token only to start it", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    const answer = await binding.call(
      "eboekhouden",
      "read",
      { resource: "relation", limit: 10 },
      caller,
    );
    expect(answer.text).toContain("Invented Klant BV");
    expect(answer.text).not.toContain(API_TOKEN);
    const read = standIn.requests.find((request) => request.path === "/v1/relation");
    expect(read?.method).toBe("GET");
    expect(read?.query.limit).toBe("10");
    expect(read?.authorization).toMatch(/^Bearer session-\d+-invented$/);
    expect(
      standIn.requests.filter((request) => JSON.stringify(request.body ?? "").includes(API_TOKEN)),
    ).toHaveLength(standIn.sessions.length);
  });

  it("changes a record with a body that fits the schema and writes it to the right route", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    const answer = await binding.call(
      "eboekhouden",
      "change",
      { record: "cost_center", body: { description: "Support", active: true } },
      caller,
    );
    expect(answer.refused).toBeUndefined();
    const sent = standIn.requests.find(
      (request) => request.method === "POST" && request.path === "/v1/costcenter",
    );
    expect(sent?.body).toEqual({ description: "Support", active: true });
  });

  it("refuses a change body that does not fit the schema before anything is sent", () => {
    const change = eboekhoudenActions().find((action) => action.name === "change");
    const parsed = change?.input.safeParse({
      record: "cost_center",
      body: { description: "x", surprise: 1 },
    });
    expect(parsed?.success).toBe(false);
    expect(Object.keys(EBOEKHOUDEN_BODIES).length).toBeGreaterThan(0);
  });

  it("deletes a product through its own route", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    await binding.call("eboekhouden", "remove", { record: "product", id: 7 }, caller);
    expect(standIn.requests.some((r) => r.method === "DELETE" && r.path === "/v1/product/7")).toBe(
      true,
    );
    expect(standIn.records["/v1/product"]).toEqual([]);
  });

  it("never sends a change a second time when no clear answer came back", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    standIn.failNextWrite("hang-up");
    await expect(
      binding.call(
        "eboekhouden",
        "change",
        { record: "cost_center", body: { description: "A" } },
        caller,
      ),
    ).rejects.toBeInstanceOf(IntegrationOutcomeUnknown);
    expect(
      standIn.requests.filter((r) => r.method === "POST" && r.path === "/v1/costcenter"),
    ).toHaveLength(1);
    standIn.failNextWrite(503);
    await expect(
      binding.call(
        "eboekhouden",
        "change",
        { record: "cost_center", body: { description: "B" } },
        caller,
      ),
    ).rejects.toBeInstanceOf(IntegrationOutcomeUnknown);
    expect(
      standIn.requests.filter((r) => r.method === "POST" && r.path === "/v1/costcenter"),
    ).toHaveLength(2);
  });

  it("starts a new session after the old one is ended and renews one before its hour is over", async () => {
    const { binding, connect, standIn, advance } = await harness();
    await connect();
    const sessionsAfterConnect = standIn.sessions.length;
    standIn.endSessions();
    const answer = await binding.call("eboekhouden", "read", { resource: "relation" }, caller);
    expect(answer.text).toContain("Invented Klant BV");
    expect(standIn.sessions.length).toBe(sessionsAfterConnect + 1);
    advance(56 * 60 * 1000);
    await binding.call("eboekhouden", "read", { resource: "relation" }, caller);
    expect(standIn.sessions.length).toBe(sessionsAfterConnect + 2);
  });

  it("replaces the token only after the new one works, and forgets everything on remove", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    await expect(connect("eb_invented_wrong_token", "eboekhouden")).rejects.toThrow();
    expect(binding.connections()).toHaveLength(1);
    await connect(API_TOKEN, "eboekhouden");
    expect(binding.connections()).toHaveLength(1);
    await binding.remove("eboekhouden");
    expect(binding.connections()).toHaveLength(0);
    expect(standIn.requests.some((r) => r.method === "DELETE" && r.path === "/v1/session")).toBe(
      true,
    );
  });

  it("numbers a default name another connection already holds", async () => {
    const { binding, connect } = await harness();
    await connect(API_TOKEN, undefined, ["e-Boekhouden"]);
    expect(binding.connections()[0]?.name).toBe("e-Boekhouden 2");
  });
});

describe("e-Boekhouden routes", () => {
  it("allows the 37 routes of the API and nothing else", () => {
    expect(EBOEKHOUDEN_ROUTE_COUNT).toBe(37);
    expect(isAllowedEboekhoudenRoute("GET", "/v1/relation")).toBe(true);
    expect(isAllowedEboekhoudenRoute("GET", "/v1/relation/12")).toBe(true);
    expect(isAllowedEboekhoudenRoute("DELETE", "/v1/relation/12")).toBe(false);
    expect(isAllowedEboekhoudenRoute("DELETE", "/v1/product/12")).toBe(true);
    expect(isAllowedEboekhoudenRoute("GET", "/v2/relation")).toBe(false);
    expect(Object.keys(EBOEKHOUDEN_RESOURCES)).toHaveLength(15);
  });
});
