import { describe, expect, it } from "vitest";
import {
  API_TOKEN,
  eboekhoudenHarness as harness,
} from "../../../../../tests/helpers/eboekhoudenHarness";
import { IntegrationOutcomeUnknown } from "../../binding";
import { REDACTED } from "../../secrets";
import { EBOEKHOUDEN_ROUTE_COUNT, isAllowedEboekhoudenRoute } from "./broker";

// Intent: the built-in e-Boekhouden kind - a hidden API token used only by a signIn broker that
// exchanges it for a session inside the protected owner, one row per token, a write with no clear
// answer never retried, and the token never in an answer. Its actions are namedActions.test.ts's.

const caller = { kind: "firstmate" } as const;

describe("eboekhoudenIntegration", () => {
  it("connects with a token that cannot list administrations, one row per token", async () => {
    const { binding, connect, standIn } = await harness();
    expect(await connect()).toEqual({ id: "eboekhouden" });
    expect(await connect()).toEqual({ id: "eboekhouden-2" });
    const [first, second] = binding.connections();
    expect([first?.name, second?.name]).toEqual(["e-Boekhouden", "e-Boekhouden 2"]);
    expect(first?.accountIdentity).not.toBe(second?.accountIdentity);
    expect(first?.health).toBe("ok");
    expect(standIn.requests.some((request) => request.path === "/v1/administration")).toBe(false);
    expect(standIn.requests.some((request) => request.path === "/v1/ledger")).toBe(true);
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

  it("reads through a session and sends the API token only to start it", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    const answer = await binding.call("eboekhouden", "list_relations", { limit: 10 }, caller);
    expect(answer.text).toContain("R-1");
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
    const answer = await binding.call("eboekhouden", "list_relations", {}, caller);
    const session = standIn.requests
      .find((r) => r.path === "/v1/relation")
      ?.authorization?.replace("Bearer ", "");
    expect(session).toBeDefined();
    expect(answer.text).not.toContain(API_TOKEN);
    expect(answer.text).not.toContain(session ?? "");
    expect(answer.text).toContain(REDACTED);
  });

  it("never sends a change a second time when no clear answer came back", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    const posts = () =>
      standIn.requests.filter((r) => r.method === "POST" && r.path === "/v1/costcenter").length;
    standIn.failNextWrite("hang-up");
    await expect(
      binding.call("eboekhouden", "create_cost_center", { body: { description: "A" } }, caller),
    ).rejects.toBeInstanceOf(IntegrationOutcomeUnknown);
    expect(posts()).toBe(1);
    standIn.failNextWrite(503);
    await expect(
      binding.call("eboekhouden", "create_cost_center", { body: { description: "B" } }, caller),
    ).rejects.toBeInstanceOf(IntegrationOutcomeUnknown);
    expect(posts()).toBe(2);
  });

  it("keeps the row healthy when a trial's module limit refuses a change, and flags a token the session exchange refused", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    standIn.failNextWrite(403, "MODULE_001");
    const answer = await binding.call(
      "eboekhouden",
      "create_cost_center",
      { body: { description: "C" } },
      caller,
    );
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain("MODULE_001");
    expect(binding.connections()[0]?.health).toBe("ok");
    standIn.failNextWrite(403, "SECURITY_001");
    const noPermission = await binding.call(
      "eboekhouden",
      "create_cost_center",
      { body: { description: "D" } },
      caller,
    );
    expect(noPermission.text).toContain("SECURITY_001");
    expect(binding.connections()[0]?.health).toBe("ok");
    standIn.endSessions();
    standIn.failSessions(400, "API_SESSION_005");
    await binding.call("eboekhouden", "list_relations", {}, caller);
    expect(binding.connections()[0]?.health).toBe("needs_reauth");
  });

  it("does not tell the crew to replace the token when sessions are rate limited", async () => {
    const { binding, connect, standIn } = await harness();
    await connect();
    standIn.endSessions();
    standIn.failSessions(429, "API_001");
    const answer = await binding.call("eboekhouden", "list_relations", {}, caller);
    expect(answer.text).toContain("API_001");
    expect(answer.text).not.toMatch(/Replace the token/);
    expect(binding.connections()[0]?.health).toBe("ok");
  });

  it("starts a new session after the old one is ended and renews one before its hour is over", async () => {
    const { binding, connect, standIn, advance } = await harness();
    await connect();
    const sessionsAfterConnect = standIn.sessions.length;
    standIn.endSessions();
    const answer = await binding.call("eboekhouden", "list_relations", {}, caller);
    expect(answer.text).toContain("R-1");
    expect(standIn.sessions.length).toBe(sessionsAfterConnect + 1);
    advance(56 * 60 * 1000);
    await binding.call("eboekhouden", "list_relations", {}, caller);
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
    await binding.call("eboekhouden", "list_relations", {}, caller);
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
