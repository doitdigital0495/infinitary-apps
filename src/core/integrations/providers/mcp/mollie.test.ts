import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import {
  isMollieAddress,
  isVerifiedMollieReadOnlyScope,
  MOLLIE_MCP_ADDRESS,
  MOLLIE_NAME,
  MOLLIE_READ_SCOPES,
  mollieWriteScopes,
  showsMollieChip,
} from "@shared/mollie";
import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import {
  MOLLIE_REFRESH_TOOL,
  MOLLIE_UNKNOWN_TOOL_ACTION,
  serveMollie,
} from "../../../../../tests/helpers/mollieStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { atUtilityQos } from "../../../utilityQos";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import { mcpIntegration } from "./mcpIntegration";
import { MOLLIE_TOOL_EFFECTS, mollieEffect, mollieStartsOff, signedOutByAuth } from "./mollie";

/**
 * Built-in read-only Mollie connector (docs/integrations.md, "Mollie"; INA-143
 * part 1, mollie_shape: hosted-pick): verifies all four read-only locks,
 * Sign in again / renewal / legacy saved-grant enforcement, neutral browser
 * return page, connection-ref + authorization-epoch + tool-identity startsOff
 * persistence with authoritative Off, and the paired-view chip gate.
 */

vi.setConfig({ testTimeout: 10_000 });

vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const REASON = "Read the latest Mollie payments for the summary.";
const closing: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

type GrantSpec = string | { omit: true } | { raw: unknown } | undefined;

async function mollieWorld(options?: {
  grant?: GrantSpec | (() => GrantSpec);
  lifetime?: number;
  root?: string;
  secrets?: ReturnType<typeof integrationKeys>;
  mollie?: Awaited<ReturnType<typeof serveMollie>>;
}) {
  const root = options?.root ?? scratchDir("mcp-mollie-");
  const secrets = options?.secrets ?? integrationKeys();
  const mollie = options?.mollie ?? (await serveMollie(options));
  let clock = Date.parse("2026-12-18T10:00:00Z");
  let browsed: Promise<string> | undefined;
  let lastBrowserPage = "";
  let service: IntegrationsService | undefined;
  const kept = new Map<string, IntegrationAsk>();
  const allowances = new Map<string, IntegrationAllowance[]>();
  const binding = mcpIntegration({
    root,
    env: () => hostEnv(),
    belowUi: (file, args) => atUtilityQos(file, args),
    cwd: () => root,
    version: "0.0.0-test",
    changed: () => service?.changed(),
    keys: secrets.keys,
    open: async (page) => {
      browsed = mollie.browse(page).then((html) => {
        lastBrowserPage = html;
        return html;
      });
    },
    now: () => clock,
    mollieReach: mollie.url,
  });
  const store = new IntegrationSettingsStore(root);
  const integrations = new IntegrationsService({
    bindings: [binding],
    store,
    asks: {
      keep: (_taskId, ask) => {
        kept.set(ask.id, ask);
      },
      present: () => {},
      take: (_taskId, id) => {
        const ask = kept.get(id);
        if (!ask || ask.sentAt !== undefined) return { refused: "already taken or absent" };
        ask.sentAt = Date.now();
        return { ask };
      },
      record: () => {},
      allow: (taskId, allowance) => {
        allowances.set(taskId, [...(allowances.get(taskId) ?? []), allowance]);
      },
      allowances: (taskId) => allowances.get(taskId) ?? [],
    },
  });
  service = integrations;
  closing.push(...(options?.mollie ? [] : [() => mollie.close()]), () => integrations.dispose());
  const add = async (name = MOLLIE_NAME, runs = MOLLIE_MCP_ADDRESS) => {
    const added = await integrations.add("mcp", { name, runs }, true);
    await browsed;
    return added;
  };
  return {
    root,
    store,
    service: integrations,
    mollie,
    secrets,
    add,
    browserPage: () => lastBrowserPage,
    call: (action: string, input: Record<string, unknown> = {}) =>
      integrations.call({ kind: "task", taskId: "task-1" }, MOLLIE_NAME, action, input, REASON),
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("Mollie read-only MCP connector", () => {
  it("recognizes Mollie's MCP address regardless of case or trailing slash, and rejects lookalikes", () => {
    expect(isMollieAddress(MOLLIE_MCP_ADDRESS)).toBe(true);
    expect(isMollieAddress("HTTPS://MCP.MOLLIE.COM/mcp/")).toBe(true);
    expect(isMollieAddress("https://mcp.mollie.com.example/mcp")).toBe(false);
    expect(isMollieAddress("https://mcp.mollie.com/mcp?x=1")).toBe(false);
    expect(isMollieAddress("http://mcp.mollie.com/mcp")).toBe(false);
  });

  it("pins the 8 provider-backed .read scopes with zero .write or unbacked scopes and validates grants", () => {
    expect(MOLLIE_READ_SCOPES).toHaveLength(8);
    expect(Object.keys(MOLLIE_TOOL_EFFECTS)).toHaveLength(16);
    expect(MOLLIE_READ_SCOPES.every((scope) => scope.endsWith(".read"))).toBe(true);
    expect(MOLLIE_READ_SCOPES).not.toContain("onboarding.read");
    expect(MOLLIE_READ_SCOPES).not.toContain("pricing-rates.read");
    expect(MOLLIE_READ_SCOPES).not.toContain("balance-transfers.read");
    expect(MOLLIE_READ_SCOPES).not.toContain("organizations.read");
    expect(MOLLIE_READ_SCOPES).not.toContain("profiles.read");
    expect(mollieWriteScopes(MOLLIE_READ_SCOPES.join(" "))).toEqual([]);
    expect(mollieWriteScopes("payments.read payments.write refunds.WRITE")).toEqual([
      "payments.write",
      "refunds.WRITE",
    ]);
    expect(isVerifiedMollieReadOnlyScope(MOLLIE_READ_SCOPES.join(" "))).toBe(true);
    expect(isVerifiedMollieReadOnlyScope("payments.read balances.read")).toBe(true);
    expect(isVerifiedMollieReadOnlyScope(undefined)).toBe(false);
    expect(isVerifiedMollieReadOnlyScope("")).toBe(false);
    expect(isVerifiedMollieReadOnlyScope("payments.read payments.write")).toBe(false);
    expect(isVerifiedMollieReadOnlyScope("balance-transfers.read")).toBe(false);
  });

  it("connects with RFC 7591 public client, neutral return page, pinned read scopes, matched mcp-data fence, and non-read/unknown tools off", async () => {
    const world = await mollieWorld();
    await world.add();

    expect(world.mollie.registrations[0]).toMatchObject({
      token_endpoint_auth_method: "none",
      scope: MOLLIE_READ_SCOPES.join(" "),
    });
    expect(world.mollie.scopesAsked).toEqual([MOLLIE_READ_SCOPES.join(" ")]);
    expect(world.mollie.clients.size).toBe(1);
    expect([...world.mollie.clients.values()][0]?.secret).toBeUndefined();
    expect(world.browserPage()).toContain(m.integrationsSignInPageReturn({ name: MOLLIE_NAME }));
    expect(world.browserPage()).not.toContain(
      m.integrationsSignInPageSignedIn({ name: MOLLIE_NAME }),
    );

    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!row) throw new Error("Mollie row missing");
    expect(row.runs).toBe(MOLLIE_MCP_ADDRESS);

    const byName = Object.fromEntries(
      row.actions.map((a) => [a.name, { effect: a.effect, enabled: a.enabled, rule: a.rule }]),
    );
    expect(byName.list_payments).toEqual({ effect: "reads", enabled: true, rule: "ask" });
    expect(byName.get_balance).toEqual({ effect: "reads", enabled: true, rule: "ask" });
    expect(byName.list_settlements).toEqual({ effect: "reads", enabled: true, rule: "ask" });
    expect(byName.create_payment).toEqual({ effect: "changes", enabled: false, rule: "never" });
    expect(byName.update_sales_invoice).toEqual({
      effect: "changes",
      enabled: false,
      rule: "never",
    });
    expect(byName[MOLLIE_UNKNOWN_TOOL_ACTION]).toEqual({
      effect: "changes",
      enabled: false,
      rule: "never",
    });

    const refusedWrite = await world.call("create_payment", { amount: "10.00", description: "x" });
    expect(refusedWrite.refused).toBe("refused");
    const refusedUnknown = await world.call(MOLLIE_UNKNOWN_TOOL_ACTION, {});
    expect(refusedUnknown.refused).toBe("refused");
    expect(world.mollie.notes.calls).toEqual([]);

    const listPaymentsTool = row.actions.find((a) => a.name === "list_payments")?.tool;
    expect(listPaymentsTool).toMatch(/^[0-9a-f]{64}$/);
    world.service.setRule(row.id, "list_payments", true, listPaymentsTool);
    const readAnswer = await world.call("list_payments", {});
    expect(readAnswer.refused).toBeUndefined();
    expect(readAnswer.text).toMatch(
      /\[\[mcp-data fence=([a-f0-9]+)[^\]]*\]\][\s\S]*tr_7UhSN1zuXS[\s\S]*\[\[\/mcp-data fence=\1\]\]/,
    );
    expect(world.mollie.notes.calls).toEqual(["list_payments"]);
  });

  it("refuses sign-in and keeps nothing when the token answer grants any .write scope", async () => {
    const world = await mollieWorld({ grant: "payments.read payments.write" });
    await expect(world.add()).rejects.toThrow(
      m.integrationsMollieWriteScopeRefused({ scopes: "payments.write" }),
    );
    expect(world.browserPage()).toContain(m.integrationsSignInPageReturn({ name: MOLLIE_NAME }));
    expect(world.service.view().integrations).toHaveLength(0);
    expect(await world.secrets.entries()).toHaveLength(0);
    expect(existsSync(join(world.root, "mcp.json"))).toBe(false);
    expect(existsSync(join(world.root, "mcp-sign-ins.json"))).toBe(false);
  });

  it("preserves custody and original credentials on refused Sign in again, allows omitted-scope renewal from a verified grant, and isolates refused/malformed renewals without installing rotated refresh keys", async () => {
    let nextGrant: GrantSpec;
    const world = await mollieWorld({ grant: () => nextGrant, lifetime: 60 });
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!row) throw new Error("Mollie row missing");
    world.service.setRule(
      row.id,
      "get_balance",
      true,
      row.actions.find((a) => a.name === "get_balance")?.tool,
    );

    const signInsPath = join(world.root, "mcp-sign-ins.json");
    const signInBefore = readFileSync(signInsPath, "utf8");
    const custodyBefore = (await world.secrets.entries()).map((e) => ({
      ref: e.ref,
      updatedAt: e.updatedAt,
    }));

    // Sign in again with a .write grant is refused without touching custody or sign-in record,
    // and the still-valid original credential continues completing a fenced read.
    nextGrant = "payments.read refunds.write";
    await expect(world.service.signInAgain(row.id)).rejects.toThrow(
      m.integrationsMollieWriteScopeRefused({ scopes: "refunds.write" }),
    );
    expect(world.mollie.scopesAsked).toEqual([
      MOLLIE_READ_SCOPES.join(" "),
      MOLLIE_READ_SCOPES.join(" "),
    ]);
    expect(readFileSync(signInsPath, "utf8")).toBe(signInBefore);
    expect(
      (await world.secrets.entries()).map((e) => ({ ref: e.ref, updatedAt: e.updatedAt })),
    ).toEqual(custodyBefore);
    const originalStillWorks = await world.call("get_balance", {});
    expect(originalStillWorks.refused).toBeUndefined();
    expect(originalStillWorks.text).toMatch(
      /\[\[mcp-data fence=([a-f0-9]+)[^\]]*\]\][\s\S]*bal_gVMhHKqSSRYJyPsuoPNFH[\s\S]*\[\[\/mcp-data fence=\1\]\]/,
    );

    // Renewal genuinely omitting `scope` succeeds from an already verified read-only grant.
    world.advance(120_000);
    nextGrant = { omit: true };
    const renewalsBeforeOmit = world.mollie.renewalsAsked.length;
    const okRenewed = await world.call("get_balance", {});
    expect(world.mollie.renewalsAsked.length).toBe(renewalsBeforeOmit + 1);
    expect(okRenewed.refused).toBeUndefined();
    expect(okRenewed.text).toContain("bal_gVMhHKqSSRYJyPsuoPNFH");

    // Isolate each refused renewal case (empty string, non-string, and .write scope) on its own
    // fresh connected row so each actually hits `/token` (with a rotated refresh_token in the
    // response) and proves custody is unchanged, the rejected token is never sent to `/mcp`,
    // and the expired row enters needs_reauth.
    for (const badRenewal of [
      { raw: "" },
      { raw: 123 },
      "balances.read balances.write",
    ] as GrantSpec[]) {
      let grant: GrantSpec;
      const isolated = await mollieWorld({ grant: () => grant, lifetime: 60 });
      await isolated.add();
      const isolatedRow = isolated.service
        .view()
        .integrations.find((entry) => entry.name === MOLLIE_NAME);
      if (!isolatedRow) throw new Error("Isolated Mollie row missing");
      const isolatedBalanceTool = isolatedRow.actions.find((a) => a.name === "get_balance")?.tool;
      isolated.service.setRule(isolatedRow.id, "get_balance", true, isolatedBalanceTool);
      const isolatedSignInsPath = join(isolated.root, "mcp-sign-ins.json");
      const signInSnap = readFileSync(isolatedSignInsPath, "utf8");
      const custodySnap = (await isolated.secrets.entries()).map((e) => ({
        ref: e.ref,
        updatedAt: e.updatedAt,
      }));
      const callsSnap = isolated.mollie.notes.calls.length;
      const bearersSnap = isolated.mollie.bearersSeen.length;
      const tokensBefore = new Set(isolated.mollie.access);

      isolated.advance(120_000);
      grant = badRenewal;
      expect((await isolated.call("get_balance", {})).refused).toBe("refused");
      expect(isolated.mollie.renewalsAsked).toHaveLength(1);
      expect(isolated.mollie.notes.calls.length).toBe(callsSnap);
      const rejectedTokens = [...isolated.mollie.access].filter((t) => !tokensBefore.has(t));
      expect(rejectedTokens.length).toBeGreaterThan(0);
      for (const seen of isolated.mollie.bearersSeen.slice(bearersSnap))
        expect(rejectedTokens).not.toContain(seen);
      expect(readFileSync(isolatedSignInsPath, "utf8")).toBe(signInSnap);
      expect(
        (await isolated.secrets.entries()).map((e) => ({ ref: e.ref, updatedAt: e.updatedAt })),
      ).toEqual(custodySnap);
      expect(
        isolated.service.view().integrations.find((e) => e.id === isolatedRow.id)?.health,
      ).toBe("needs_reauth");
    }
  });

  it("ignores both a superseded succeeding renewal, a superseded refusing renewal, and a delayed 401 from an older link after Sign in again commits", async () => {
    for (const staleOutcome of ["succeed", "refuse"] as const) {
      let nextGrant: GrantSpec;
      const world = await mollieWorld({ grant: () => nextGrant, lifetime: 60 });
      await world.add();
      const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
      if (!row) throw new Error("Mollie row missing");
      const balToolA = row.actions.find((a) => a.name === "get_balance")?.tool;
      world.service.setRule(row.id, "get_balance", true, balToolA);

      let releaseRenewal!: () => void;
      let renewalStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        renewalStarted = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        releaseRenewal = resolve;
      });
      world.mollie.onRenewal = async () => {
        renewalStarted();
        await gate;
      };

      // Trigger authorization A's renewal and pause it AFTER the stand-in computes its response
      // (a real 200 read-only token + rotated refresh for "succeed", or a real 200 .write scope
      // refusal for "refuse").
      world.advance(120_000);
      nextGrant = staleOutcome === "refuse" ? "balances.read balances.write" : undefined;
      const staleCall = world.call("get_balance", {});
      await started;

      const planned = world.mollie.renewalResponses[0];
      expect(planned?.status).toBe(200);
      if (staleOutcome === "succeed") {
        expect(typeof planned?.body.access_token).toBe("string");
        expect(typeof planned?.body.refresh_token).toBe("string");
      } else {
        expect(planned?.body.scope).toBe("balances.read balances.write");
      }
      const staleToken = String(planned?.body.access_token ?? "");

      // Commit replacement authorization B while A's renewal response is still held in flight.
      world.mollie.onRenewal = undefined;
      nextGrant = undefined;
      const tokensBeforeB = new Set(world.mollie.access);
      world.advance(10_000);
      await world.service.signInAgain(row.id);
      const tokenB = [...world.mollie.access].find((t) => !tokensBeforeB.has(t));
      expect(tokenB).toBeTruthy();
      expect(tokenB).not.toBe(staleToken);
      const signInsPath = join(world.root, "mcp-sign-ins.json");
      const signInB = readFileSync(signInsPath, "utf8");
      const custodyB = (await world.secrets.entries()).map((e) => ({
        ref: e.ref,
        updatedAt: e.updatedAt,
      }));

      // Release A's stale renewal response; B must stay healthy and keep its own token & custody.
      releaseRenewal();
      await staleCall.catch(() => undefined);

      expect(world.service.view().integrations.find((e) => e.id === row.id)?.health).toBe("ok");
      expect(readFileSync(signInsPath, "utf8")).toBe(signInB);
      expect(
        (await world.secrets.entries()).map((e) => ({ ref: e.ref, updatedAt: e.updatedAt })),
      ).toEqual(custodyB);
      const rowB = world.service.view().integrations.find((e) => e.id === row.id);
      world.service.setRule(
        row.id,
        "get_balance",
        true,
        rowB?.actions.find((a) => a.name === "get_balance")?.tool,
      );
      const bearersBeforeRead = world.mollie.bearersSeen.length;
      const readB = await world.call("get_balance", {});
      expect(readB.refused).toBeUndefined();
      const seenAfter = world.mollie.bearersSeen.slice(bearersBeforeRead);
      expect(seenAfter).toContain(tokenB);
      if (staleToken) expect(seenAfter).not.toContain(staleToken);
    }

    // Delayed HTTP 401 from an older link's unauthorized retry must not sign out or clear replacement B.
    const delayed = await mollieWorld({ lifetime: 3600 });
    await delayed.add();
    const rowA = delayed.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!rowA) throw new Error("Mollie row missing");
    delayed.service.setRule(
      rowA.id,
      "get_balance",
      true,
      rowA.actions.find((a) => a.name === "get_balance")?.tool,
    );
    let releaseRetryRenewal!: () => void;
    let retryRenewalStarted!: () => void;
    const retryStarted = new Promise<void>((resolve) => {
      retryRenewalStarted = resolve;
    });
    const retryGate = new Promise<void>((resolve) => {
      releaseRetryRenewal = resolve;
    });
    delayed.mollie.onRenewal = async () => {
      retryRenewalStarted();
      await retryGate;
    };
    // Expire A's access token on the server so link A receives 401 and enters onUnauthorized -> renew.
    delayed.mollie.expireAccess();
    const inFlightA = delayed.call("get_balance", {});
    await retryStarted;

    // Commit replacement authorization B while A's unauthorized-retry renewal is paused.
    delayed.mollie.onRenewal = undefined;
    const tokensBeforeB = new Set(delayed.mollie.access);
    delayed.advance(10_000);
    await delayed.service.signInAgain(rowA.id);
    const tokenB = [...delayed.mollie.access].find((t) => !tokensBeforeB.has(t));
    expect(tokenB).toBeTruthy();

    // Release A's paused renewal so link A retries /mcp, receives final 401 -> UnauthorizedError -> signedOutBy.
    releaseRetryRenewal();
    await inFlightA.catch(() => undefined);
    expect(delayed.service.view().integrations.find((e) => e.id === rowA.id)?.health).toBe("ok");
    const rowB = delayed.service.view().integrations.find((e) => e.id === rowA.id);
    delayed.service.setRule(
      rowA.id,
      "get_balance",
      true,
      rowB?.actions.find((a) => a.name === "get_balance")?.tool,
    );
    const bearersBeforeB = delayed.mollie.bearersSeen.length;
    const readB = await delayed.call("get_balance", {});
    expect(readB.refused).toBeUndefined();
    expect(delayed.mollie.bearersSeen.slice(bearersBeforeB)).toContain(tokenB);
  });

  it("keeps committed identity, opt-ins, approvals, and credentials intact when a Sign in again candidate fails its MCP connection while Settings refreshes", async () => {
    const world = await mollieWorld({ lifetime: 3600 });
    await world.add();
    const getRow = () => {
      const found = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
      if (!found) throw new Error("Mollie row missing");
      return found;
    };
    const row = getRow();
    const balTool = row.actions.find((a) => a.name === "get_balance")?.tool;
    const unknownTool = row.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)?.tool;
    if (!balTool || !unknownTool) throw new Error("Expected Mollie action tokens");
    world.service.setRule(row.id, "get_balance", true, balTool);
    world.service.configure(row.id, {
      actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
      actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: unknownTool },
    });

    const tokensBefore = new Set(world.mollie.access);
    let candidateHeld!: () => void;
    const heldPromise = new Promise<void>((resolve) => {
      candidateHeld = resolve;
    });
    let candidateReply: import("node:http").ServerResponse | undefined;
    world.mollie.hold = (bearer, reply) => {
      if (bearer && !tokensBefore.has(bearer)) {
        candidateReply = reply;
        candidateHeld();
        return true;
      }
      return false;
    };

    world.advance(10_000);
    const pendingReauth = world.service.signInAgain(row.id);
    await heldPromise;

    // Settings refreshes mid-connection: committed identity, Always allowed, and startsOff opt-in stay intact!
    const midView = getRow();
    expect(midView.health).toBe("ok");
    expect(midView.actions.find((a) => a.name === "get_balance")?.rule).toBe("allow");
    expect(midView.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)?.enabled).toBe(true);
    expect(midView.actions.find((a) => a.name === "get_balance")?.tool).toBe(balTool);

    // Candidate MCP connection fails with HTTP 500; committed row and credentials remain intact.
    world.mollie.hold = (bearer, reply) => {
      if (bearer && !tokensBefore.has(bearer)) {
        reply.writeHead(500).end("server error");
        return true;
      }
      return false;
    };
    candidateReply?.writeHead(500).end("server error");
    await expect(pendingReauth).rejects.toThrow();
    world.mollie.hold = undefined;

    const afterView = getRow();
    expect(afterView.health).toBe("ok");
    expect(afterView.actions.find((a) => a.name === "get_balance")?.rule).toBe("allow");
    expect(afterView.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)?.enabled).toBe(
      true,
    );
    const read = await world.call("get_balance", {});
    expect(read.refused).toBeUndefined();
    expect(read.text).toContain("bal_gVMhHKqSSRYJyPsuoPNFH");
  });

  it("refuses a pre-existing legacy Mollie sign-in before any token use, outgoing bearer, or renewal attempt", async () => {
    const world = await mollieWorld();
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!row) throw new Error("Mollie row missing");
    world.service.setRule(
      row.id,
      "list_payments",
      true,
      row.actions.find((a) => a.name === "list_payments")?.tool,
    );

    // Simulate an older build's generic Mollie sign-in saved without a scope field.
    const signInsPath = join(world.root, "mcp-sign-ins.json");
    const saved = JSON.parse(readFileSync(signInsPath, "utf8")) as {
      signIns: Record<string, unknown>[];
    };
    const firstSignIn = saved.signIns[0];
    if (!firstSignIn) throw new Error("Saved sign-in missing");
    delete firstSignIn.scope;
    writeFileSync(signInsPath, JSON.stringify(saved, null, 2));

    const bearersBeforeReopen = world.mollie.bearersSeen.length;
    const reopened = await mollieWorld({
      root: world.root,
      secrets: world.secrets,
      mollie: world.mollie,
    });
    const reopenedRow = reopened.service
      .view()
      .integrations.find((entry) => entry.name === MOLLIE_NAME);
    expect(reopenedRow?.health).toBe("needs_reauth");
    // Even after expiring access tokens (forcing the renewal path), zero renewal requests or outgoing bearers leave the host.
    world.mollie.expireAccess();
    const refused = await reopened.call("list_payments", {});
    expect(refused.refused).toBe("refused");
    expect(world.mollie.renewalsAsked).toEqual([]);
    expect(world.mollie.bearersSeen.slice(bearersBeforeReopen)).toEqual([]);
    expect(world.mollie.notes.calls).toEqual([]);
  });

  it("binds startsOff opt-ins and approvals to committed authorization and displayed tool definition, retires disappeared or changed tools, preserves renewals, and keeps Off authoritative", async () => {
    const world = await mollieWorld({ lifetime: 60 });
    await world.add();
    const getRow = () => {
      const found = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
      if (!found) throw new Error("Mollie row missing");
      return found;
    };
    const unknownAction = () => {
      const action = getRow().actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION);
      if (!action?.tool) throw new Error("Unknown tool action missing");
      return action;
    };
    const row = getRow();
    const initialDisplayedToken = unknownAction().tool as string;

    // Stale or missing actionTools when enabling a startsOff tool is declined.
    expect(() =>
      world.service.configure(row.id, { actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true } }),
    ).toThrow(/changed since Settings showed it/i);
    expect(() =>
      world.service.configure(row.id, {
        actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
        actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: "wrong-tool" },
      }),
    ).toThrow(/changed since Settings showed it/i);

    // Opting in with matching displayed token succeeds and stores in actions-on.json without touching settings.json's `on`.
    world.service.configure(row.id, {
      actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
      actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: initialDisplayedToken },
    });
    expect(unknownAction().enabled).toBe(true);
    const rawSettings = JSON.parse(readFileSync(join(world.root, "settings.json"), "utf8"));
    expect(rawSettings[row.id]?.on).toBeUndefined();

    // Ordinary token renewal preserves both opted-in startsOff tools and Always allowed rules.
    const initialBalanceToken = getRow().actions.find((a) => a.name === "get_balance")?.tool;
    expect(() => world.service.setRule(row.id, "get_balance", true)).toThrow();
    world.service.setRule(row.id, "get_balance", true, initialBalanceToken);
    world.advance(120_000);
    expect((await world.call("get_balance", {})).refused).toBeUndefined();
    expect(unknownAction().enabled).toBe(true);
    expect(getRow().actions.find((a) => a.name === "get_balance")?.rule).toBe("allow");

    // Explicit Off in settings.json overrides actions-on.json.
    const withOff = {
      ...rawSettings,
      [row.id]: { ...(rawSettings[row.id] ?? {}), off: [MOLLIE_UNKNOWN_TOOL_ACTION] },
    };
    writeFileSync(join(world.root, "settings.json"), JSON.stringify(withOff, null, 2));
    expect(unknownAction().enabled).toBe(false);

    // Re-enabling clears explicit Off; Sign in again rotates row ref so both Always allowed rules
    // and startsOff opt-ins reset, and stale displayed tokens for BOTH configure and setRule are declined.
    world.service.configure(row.id, {
      actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
      actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: initialDisplayedToken },
    });
    expect(unknownAction().enabled).toBe(true);
    world.advance(10_000);
    await world.service.signInAgain(row.id);
    expect(unknownAction().enabled).toBe(false);
    expect(getRow().actions.find((a) => a.name === "get_balance")?.rule).toBe("ask");
    expect(() => world.service.setRule(row.id, "get_balance", true, initialBalanceToken)).toThrow();
    expect(() =>
      world.service.configure(row.id, {
        actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
        actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: initialDisplayedToken },
      }),
    ).toThrow(/changed since Settings showed it/i);
    expect(unknownAction().enabled).toBe(false);

    // Changing get_balance's inputSchema with an UNCHANGED description invalidates its stored Always allowed
    // grant and rejects a stale setRule token from before the schema change.
    const postReauthBalanceToken = getRow().actions.find((a) => a.name === "get_balance")?.tool;
    world.service.setRule(row.id, "get_balance", true, postReauthBalanceToken);
    expect(getRow().actions.find((a) => a.name === "get_balance")?.rule).toBe("allow");
    world.mollie.notes.changeBalanceSchemaOnly();
    await world.service.check(row.id);
    expect(getRow().actions.find((a) => a.name === "get_balance")?.rule).toBe("ask");
    expect(() =>
      world.service.setRule(row.id, "get_balance", true, postReauthBalanceToken),
    ).toThrow();

    // Re-opt in under the new authorization, then change the tool's definition under the SAME raw name:
    // the opt-in is retired, stale switches are declined, and even reverting the definition starts Off.
    const postReauthToken = unknownAction().tool as string;
    expect(postReauthToken).not.toBe(initialDisplayedToken);
    world.service.configure(row.id, {
      actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
      actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: postReauthToken },
    });
    expect(unknownAction().enabled).toBe(true);
    world.mollie.notes.changeUnknownToolDefinition();
    await world.service.check(row.id);
    expect(unknownAction().enabled).toBe(false);
    expect(() =>
      world.service.configure(row.id, {
        actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
        actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: postReauthToken },
      }),
    ).toThrow(/changed since Settings showed it/i);
    world.mollie.notes.restoreUnknownToolDefinition();
    await world.service.check(row.id);
    expect(unknownAction().enabled).toBe(false);

    // Opt in again, hide the tool on refresh, then bring it back: retired on disappearance, so it starts Off.
    world.service.configure(row.id, {
      actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
      actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: unknownAction().tool as string },
    });
    expect(unknownAction().enabled).toBe(true);
    world.mollie.notes.hideUnknownTool();
    await world.service.check(row.id);
    expect(getRow().actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)).toBeUndefined();
    world.mollie.notes.showUnknownTool();
    await world.service.check(row.id);
    expect(unknownAction().enabled).toBe(false);

    // Opt in again, then replace with a differently-named tool sharing the SAME normalized action name:
    // starts Off and rejects the stale displayed token.
    const beforeReplaceToken = unknownAction().tool as string;
    world.service.configure(row.id, {
      actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
      actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: beforeReplaceToken },
    });
    world.mollie.notes.replaceUnknownTool();
    world.mollie.notes.revealExtraTool();
    await world.service.check(row.id);
    const refreshed = getRow();
    expect(refreshed.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)).toMatchObject({
      effect: "changes",
      enabled: false,
      rule: "never",
    });
    const replacedToken = refreshed.actions.find(
      (a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION,
    )?.tool;
    expect(replacedToken).toMatch(/^[0-9a-f]{64}$/);
    expect(replacedToken).not.toBe(beforeReplaceToken);
    expect(() =>
      world.service.configure(row.id, {
        actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
        actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: beforeReplaceToken },
      }),
    ).toThrow(/changed since Settings showed it/i);
    expect(refreshed.actions.find((a) => a.name === MOLLIE_REFRESH_TOOL)).toMatchObject({
      effect: "changes",
      enabled: false,
      rule: "never",
    });
  });

  it("exposes Mollie tool effects and hides the Mollie chip until home capability is known", () => {
    expect(showsMollieChip(null, [])).toBe(false);
    expect(showsMollieChip({ role: "home" }, [])).toBe(true);
    expect(showsMollieChip({ role: "view" }, [])).toBe(false);
    expect(showsMollieChip({ role: "view", mollieConnector: true }, [])).toBe(true);
    expect(showsMollieChip({ role: "home" }, [{ kind: "mcp", runs: MOLLIE_MCP_ADDRESS }])).toBe(
      false,
    );
    expect(MOLLIE_TOOL_EFFECTS.list_payments).toBe("reads");
    expect(mollieEffect("create_payment")).toBe("changes");
    expect(mollieStartsOff("list_payments")).toBe(false);
    expect(mollieStartsOff("create_payment")).toBe(true);
    let signedOutCount = 0;
    const stale = signedOutByAuth({
      isUnauthorized: true,
      hasSignIn: true,
      currentAuth: "auth-B",
      expectedAuth: "auth-A",
      staleError: () => new Error("stale-auth"),
      signOut: () => {
        signedOutCount += 1;
        return new Error("signed-out");
      },
    });
    expect(stale?.message).toBe("stale-auth");
    expect(signedOutCount).toBe(0);
    const current = signedOutByAuth({
      isUnauthorized: true,
      hasSignIn: true,
      currentAuth: "auth-B",
      expectedAuth: "auth-B",
      staleError: () => new Error("stale-auth"),
      signOut: () => {
        signedOutCount += 1;
        return new Error("signed-out");
      },
    });
    expect(current?.message).toBe("signed-out");
    expect(signedOutCount).toBe(1);
  });
});
