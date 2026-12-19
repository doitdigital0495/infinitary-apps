import { join } from "node:path";
import type { IntegrationAsk } from "@shared/writeAsk";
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
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import type { IntegrationKeys } from "../../secrets";
import { REDACTED } from "../../secrets";
import { eboekhoudenActions } from "./actions";
import { EBOEKHOUDEN_ROUTE_COUNT, isAllowedEboekhoudenRoute } from "./broker";
import { eboekhoudenIntegration } from "./eboekhoudenIntegration";

// Intent: the built-in e-Boekhouden kind - a hidden API token used only by a signIn broker that
// exchanges it for a session inside the protected owner, one row per token, reads and
// checked changes on the fixed OpenAPI routes, a delete that starts off, a write with no clear
// answer never retried, and the token never in an answer.

const API_TOKEN = "eb_invented_api_token_value";
const caller = { kind: "firstmate" } as const;

const standIns: EboekhoudenStandIn[] = [];
afterEach(async () => {
  await Promise.all(standIns.splice(0).map((standIn) => standIn.close()));
});

async function harness() {
  const standIn = await startEboekhoudenStandIn({ apiToken: API_TOKEN });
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
  return { binding, secrets, standIn, connect, advance: (ms: number) => (clock += ms) };
}

describe("eboekhoudenIntegration", () => {
  it("connects with a token that cannot list administrations, one row per token", async () => {
    const { binding, connect, standIn } = await harness();
    expect(await connect()).toEqual({ id: "eboekhouden" });
    expect(await connect()).toEqual({ id: "eboekhouden-2" });
    const [first, second] = binding.connections();
    expect([first?.name, second?.name]).toEqual(["e-Boekhouden", "e-Boekhouden 2"]);
    expect(first?.accountIdentity).not.toBe(second?.accountIdentity);
    expect(first?.health).toBe("ok");
    expect(first?.actions.map((action) => action.name)).toEqual([
      "read",
      "change",
      "send_invoice",
      "remove",
    ]);
    expect(standIn.requests.some((request) => request.path === "/v1/administration")).toBe(false);
    expect(standIn.requests.some((request) => request.path === "/v1/ledger")).toBe(true);
  });

  it("tells the crew the email fields under send_invoice only", async () => {
    const { binding, connect } = await harness();
    await connect();
    const about = binding.connections()[0]?.about ?? "";
    const [change, sent] = about.split("send_invoice's body");
    expect(sent).toMatch(/fromEmail:string, fromName:string, subject:string, body:string/);
    expect(sent).toMatch(/attachUbl:boolean, invoiceUbl:boolean/);
    expect(change).not.toMatch(/(^|[ ,{])email\*?:/);
    expect(change).toMatch(/directDebit:object \{iban\*:string<=150/);
    expect(change).toMatch(/mutation:object \{description:string<=200/);
  });

  it("refuses a wrong token without keeping a row or an entry", async () => {
    const { binding, secrets, connect } = await harness();
    await expect(connect("eb_invented_wrong_token")).rejects.toThrow(/did not accept/);
    expect(binding.connections()).toHaveLength(0);
    expect((await secrets.view()).entries).toEqual([]);
  });

  it("says what e-Boekhouden answered when the answer is not about the token", async () => {
    const { binding, connect, standIn } = await harness();
    standIn.failSessions(429, "API_001");
    await expect(connect()).rejects.toThrow(/API_001/);
    standIn.failSessions(403, "SECURITY_004");
    await expect(connect()).rejects.toThrow(/SECURITY_004/);
    expect(binding.connections()).toHaveLength(0);
  });

  it("starts remove off, asks every time, and counts the emailed invoice as a send", () => {
    const byName = Object.fromEntries(eboekhoudenActions().map((action) => [action.name, action]));
    expect(byName.remove).toMatchObject({ effect: "changes", startsOff: true, noLasting: true });
    expect(byName.change?.effect).toBe("changes");
    expect(byName.send_invoice?.effect).toBe("sends");
    expect(byName.read?.effect).toBe("reads");
  });

  it("refuses Always allowed for remove through the service, and a switched-on delete still asks", async () => {
    const { binding, connect } = await harness();
    await connect();
    const kept = new Map<string, IntegrationAsk>();
    const service = new IntegrationsService({
      bindings: [binding],
      store: new IntegrationSettingsStore(join(scratchDir("eboekhouden-service-"), "settings")),
      asks: {
        keep: (_taskId, ask) => void kept.set(ask.id, ask),
        present: () => {},
        take: (_taskId, id) => {
          const ask = kept.get(id);
          return ask ? { ask } : { refused: "absent" };
        },
        record: () => {},
        allow: () => {},
        allowances: () => [],
      },
    });
    const row = service.view().integrations.find((entry) => entry.kind === "eboekhouden");
    if (!row) throw new Error("e-Boekhouden row missing");
    expect(() => service.setRule(row.id, "remove", true)).toThrow(/asks on every call/);
    service.configure(row.id, { actions: { remove: true } });
    const call = () =>
      service.call(
        { kind: "task", taskId: "task-1" },
        row.name,
        "remove",
        { record: "product", id: 7 },
        "Delete a product",
      );
    await call();
    expect(kept.size).toBe(1);
    expect([...kept.values()][0]?.always).toBe("none");
    kept.clear();
    await call();
    expect(kept.size).toBe(1);
    service.dispose();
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
    const read = standIn.requests.find((request) => request.path === "/v1/relation");
    expect(read?.method).toBe("GET");
    expect(read?.query.limit).toBe("10");
    expect(read?.authorization).toMatch(/^Bearer session-\d+-invented$/);
    const bodiesWithToken = standIn.requests.filter((request) =>
      JSON.stringify(request.body ?? "").includes(API_TOKEN),
    );
    expect(bodiesWithToken).toHaveLength(standIn.sessions.length);
  });

  it("redacts the API token and the session token from an answer that echoes them", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    const answer = await binding.call("eboekhouden", "read", { resource: "relation" }, caller);
    const session = standIn.requests
      .find((r) => r.path === "/v1/relation")
      ?.authorization?.replace("Bearer ", "");
    expect(session).toBeDefined();
    expect(answer.text).not.toContain(API_TOKEN);
    expect(answer.text).not.toContain(session ?? "");
    expect(answer.text).toContain(REDACTED);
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

  it("refuses a change body that does not fit the schema, naming the field", () => {
    const change = eboekhoudenActions().find((action) => action.name === "change");
    const parsed = change?.input.safeParse({
      record: "cost_center",
      body: { description: "x", surprise: 1 },
    });
    expect(parsed?.success).toBe(false);
    expect(JSON.stringify(parsed?.error?.issues)).toContain("surprise");
  });

  it("keeps an invoice with email out of change and sends it only through send_invoice", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    const specs = eboekhoudenActions();
    const withoutEmail = {
      relationId: 1,
      templateId: 1,
      termOfPayment: 14,
      items: [{ description: "Consult", vatCode: "HOOG_VERK_21", ledgerId: 1, quantity: 1 }],
    };
    const invoice = { ...withoutEmail, email: { fromEmail: "a@invented.example" } };
    const viaChange = specs
      .find((action) => action.name === "change")
      ?.input.safeParse({ record: "invoice", body: invoice });
    expect(viaChange?.success).toBe(false);
    expect(JSON.stringify(viaChange?.error?.issues)).toContain("send_invoice");
    const send = specs.find((action) => action.name === "send_invoice");
    expect(send?.input.safeParse({ body: withoutEmail }).success).toBe(false);
    const parsed = send?.input.safeParse({ body: invoice });
    expect(parsed?.success).toBe(true);
    await binding.call("eboekhouden", "send_invoice", parsed?.data, caller);
    expect(standIn.requests.some((r) => r.method === "POST" && r.path === "/v1/invoice")).toBe(
      true,
    );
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
    const posts = () =>
      standIn.requests.filter((r) => r.method === "POST" && r.path === "/v1/costcenter").length;
    standIn.failNextWrite("hang-up");
    await expect(
      binding.call(
        "eboekhouden",
        "change",
        { record: "cost_center", body: { description: "A" } },
        caller,
      ),
    ).rejects.toBeInstanceOf(IntegrationOutcomeUnknown);
    expect(posts()).toBe(1);
    standIn.failNextWrite(503);
    await expect(
      binding.call(
        "eboekhouden",
        "change",
        { record: "cost_center", body: { description: "B" } },
        caller,
      ),
    ).rejects.toBeInstanceOf(IntegrationOutcomeUnknown);
    expect(posts()).toBe(2);
  });

  it("keeps the row healthy when a trial's module limit refuses a change, and flags a token the session exchange refused", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    standIn.failNextWrite(403, "MODULE_001");
    const answer = await binding.call(
      "eboekhouden",
      "change",
      { record: "cost_center", body: { description: "C" } },
      caller,
    );
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain("MODULE_001");
    expect(binding.connections()[0]?.health).toBe("ok");
    standIn.failNextWrite(403, "SECURITY_001");
    const noPermission = await binding.call(
      "eboekhouden",
      "change",
      { record: "cost_center", body: { description: "D" } },
      caller,
    );
    expect(noPermission.text).toContain("SECURITY_001");
    expect(binding.connections()[0]?.health).toBe("ok");
    standIn.endSessions();
    standIn.failSessions(400, "API_SESSION_005");
    await binding.call("eboekhouden", "read", { resource: "relation" }, caller);
    expect(binding.connections()[0]?.health).toBe("needs_reauth");
  });

  it("does not tell the crew to replace the token when sessions are rate limited", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    standIn.endSessions();
    standIn.failSessions(429, "API_001");
    const answer = await binding.call("eboekhouden", "read", { resource: "relation" }, caller);
    expect(answer.text).toContain("API_001");
    expect(answer.text).not.toMatch(/Replace the token/);
    expect(binding.connections()[0]?.health).toBe("ok");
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

  it("replaces the token only after the new one works, as a new identity", async () => {
    const { binding, secrets, connect, standIn } = await harness();
    await connect();
    const before = binding.connections()[0]?.accountIdentity;
    await expect(connect("eb_invented_wrong_token", "eboekhouden")).rejects.toThrow();
    expect(binding.connections()[0]?.accountIdentity).toBe(before);
    expect((await secrets.view()).entries).toHaveLength(1);
    await connect(API_TOKEN, "eboekhouden");
    expect(binding.connections()).toHaveLength(1);
    expect(binding.connections()[0]?.accountIdentity).not.toBe(before);
    expect((await secrets.view()).entries).toHaveLength(1);
    expect(
      standIn.requests.filter((r) => r.method === "DELETE" && r.path === "/v1/session"),
    ).toHaveLength(1);
  });

  it("forgets the row, the hidden entry and the session on remove", async () => {
    const { binding, secrets, connect, standIn } = await harness();
    await connect();
    await binding.call("eboekhouden", "read", { resource: "relation" }, caller);
    expect((await secrets.view()).entries).toHaveLength(1);
    await binding.remove("eboekhouden");
    expect(binding.connections()).toHaveLength(0);
    expect((await secrets.view()).entries).toEqual([]);
    expect(
      standIn.requests.filter((r) => r.method === "DELETE" && r.path === "/v1/session"),
    ).toHaveLength(1);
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
  });
});
