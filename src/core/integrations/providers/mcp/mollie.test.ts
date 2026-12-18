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
  MOLLIE_UNKNOWN_TOOL,
  MOLLIE_UNKNOWN_TOOL_ACTION,
  MOLLIE_UNKNOWN_TOOL_REPLACEMENT,
  serveMollie,
} from "../../../../../tests/helpers/mollieStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { atUtilityQos } from "../../../utilityQos";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import { mcpIntegration } from "./mcpIntegration";
import { MOLLIE_TOOL_EFFECTS, mollieEffect, mollieStartsOff } from "./mollie";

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

  it("pins the 14 tool-backed .read scopes with zero .write or unrelated scopes and validates grants", () => {
    expect(MOLLIE_READ_SCOPES).toHaveLength(14);
    expect(MOLLIE_READ_SCOPES.every((scope) => scope.endsWith(".read"))).toBe(true);
    expect(MOLLIE_READ_SCOPES).not.toContain("onboarding.read");
    expect(MOLLIE_READ_SCOPES).not.toContain("pricing-rates.read");
    expect(MOLLIE_READ_SCOPES).not.toContain("balance-transfers.read");
    expect(MOLLIE_READ_SCOPES).not.toContain("organizations.read");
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

    world.service.setRule(row.id, "list_payments", true, row.runsRevision);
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

  it("preserves custody and original credentials on refused Sign in again and refused or malformed renewals, while allowing omitted scope from a verified grant", async () => {
    let nextGrant: GrantSpec;
    const world = await mollieWorld({ grant: () => nextGrant, lifetime: 60 });
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!row) throw new Error("Mollie row missing");
    world.service.setRule(row.id, "get_balance", true, row.runsRevision);

    const signInsPath = join(world.root, "mcp-sign-ins.json");
    const signInBefore = readFileSync(signInsPath, "utf8");
    const custodyBefore = (await world.secrets.entries()).map((e) => ({
      ref: e.ref,
      updatedAt: e.updatedAt,
    }));

    // Sign in again with a .write grant is refused without touching custody or sign-in record, and original credentials still work.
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
    const okRenewed = await world.call("get_balance", {});
    expect(okRenewed.refused).toBeUndefined();
    expect(okRenewed.text).toContain("bal_gVMhHKqSSRYJyPsuoPNFH");

    // Renewal with explicit empty string `scope: ""` is malformed and refused without mutating custody.
    const custodyBeforeEmpty = (await world.secrets.entries()).map((e) => ({
      ref: e.ref,
      updatedAt: e.updatedAt,
    }));
    const callsBeforeMalformed = world.mollie.notes.calls.length;
    world.advance(120_000);
    nextGrant = { raw: "" };
    expect((await world.call("get_balance", {})).refused).toBe("refused");
    expect(world.mollie.notes.calls.length).toBe(callsBeforeMalformed);
    expect(
      (await world.secrets.entries()).map((e) => ({ ref: e.ref, updatedAt: e.updatedAt })),
    ).toEqual(custodyBeforeEmpty);
    expect(world.service.view().integrations.find((e) => e.id === row.id)?.health).toBe(
      "needs_reauth",
    );

    // Renewal with non-string `scope: 123` is also malformed and refused.
    world.advance(120_000);
    nextGrant = { raw: 123 };
    expect((await world.call("get_balance", {})).refused).toBe("refused");
    expect(world.mollie.notes.calls.length).toBe(callsBeforeMalformed);

    // Renewal returning a .write scope is refused without installing the token or mutating custody.
    world.advance(120_000);
    nextGrant = "balances.read balances.write";
    expect((await world.call("get_balance", {})).refused).toBe("refused");
    expect(world.mollie.notes.calls.length).toBe(callsBeforeMalformed);
    expect(readFileSync(signInsPath, "utf8")).toBe(signInBefore);
    expect(
      (await world.secrets.entries()).map((e) => ({ ref: e.ref, updatedAt: e.updatedAt })),
    ).toEqual(custodyBeforeEmpty);
  });

  it("refuses a pre-existing legacy Mollie sign-in before any token use or renewal attempt", async () => {
    const world = await mollieWorld();
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!row) throw new Error("Mollie row missing");
    world.service.setRule(row.id, "list_payments", true, row.runsRevision);

    // Simulate an older build's generic Mollie sign-in saved without a scope field.
    const signInsPath = join(world.root, "mcp-sign-ins.json");
    const saved = JSON.parse(readFileSync(signInsPath, "utf8")) as {
      signIns: Record<string, unknown>[];
    };
    const firstSignIn = saved.signIns[0];
    if (!firstSignIn) throw new Error("Saved sign-in missing");
    delete firstSignIn.scope;
    writeFileSync(signInsPath, JSON.stringify(saved, null, 2));

    const reopened = await mollieWorld({
      root: world.root,
      secrets: world.secrets,
      mollie: world.mollie,
    });
    const reopenedRow = reopened.service
      .view()
      .integrations.find((entry) => entry.name === MOLLIE_NAME);
    expect(reopenedRow?.health).toBe("needs_reauth");
    // Even after expiring access tokens (forcing the renewal path), zero renewal or MCP calls leave the host.
    world.mollie.expireAccess();
    const refused = await reopened.call("list_payments", {});
    expect(refused.refused).toBe("refused");
    expect(world.mollie.renewalsAsked).toEqual([]);
    expect(world.mollie.notes.calls).toEqual([]);
  });

  it("binds startsOff opt-ins to authorization epoch and displayed tool identity, declines stale switches, preserves renewals, and keeps Off authoritative", async () => {
    const world = await mollieWorld({ lifetime: 60 });
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!row) throw new Error("Mollie row missing");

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

    // Opting in with matching tool identity succeeds and stores under consent key in actions-on.json.
    world.service.configure(row.id, {
      actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
      actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: MOLLIE_UNKNOWN_TOOL },
    });
    const afterOn = world.service.view().integrations.find((entry) => entry.id === row.id);
    expect(afterOn?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)?.enabled).toBe(true);
    const rawSettings = JSON.parse(readFileSync(join(world.root, "settings.json"), "utf8"));
    expect(rawSettings[row.id]?.on).toBeUndefined();
    const rawOn = JSON.parse(readFileSync(join(world.root, "actions-on.json"), "utf8"));
    const keys = Object.keys(rawOn);
    expect(keys).toHaveLength(1);
    const key = keys[0];
    if (!key) throw new Error("Consent key missing");
    expect(rawOn[key]).toEqual([MOLLIE_UNKNOWN_TOOL]);

    // Ordinary token renewal preserves opted-in startsOff tools.
    world.service.setRule(row.id, "get_balance", true, row.runsRevision);
    world.advance(120_000);
    expect((await world.call("get_balance", {})).refused).toBeUndefined();
    expect(
      world.service
        .view()
        .integrations.find((entry) => entry.id === row.id)
        ?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)?.enabled,
    ).toBe(true);

    // Explicit Off in settings.json overrides actions-on.json.
    const withOff = {
      ...rawSettings,
      [row.id]: { ...(rawSettings[row.id] ?? {}), off: [MOLLIE_UNKNOWN_TOOL_ACTION] },
    };
    writeFileSync(join(world.root, "settings.json"), JSON.stringify(withOff, null, 2));
    expect(
      world.service
        .view()
        .integrations.find((entry) => entry.id === row.id)
        ?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)?.enabled,
    ).toBe(false);

    // Re-enabling clears explicit Off, then Sign in again rotates consentEpoch so opt-in resets to Off.
    world.service.configure(row.id, {
      actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
      actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: MOLLIE_UNKNOWN_TOOL },
    });
    expect(
      world.service
        .view()
        .integrations.find((entry) => entry.id === row.id)
        ?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)?.enabled,
    ).toBe(true);
    world.advance(10_000);
    await world.service.signInAgain(row.id);
    expect(
      world.service
        .view()
        .integrations.find((entry) => entry.id === row.id)
        ?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)?.enabled,
    ).toBe(false);

    // Re-opt in, then replace the server tool with one that normalizes to the SAME action name: starts Off and rejects stale actionTools!
    world.service.configure(row.id, {
      actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
      actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: MOLLIE_UNKNOWN_TOOL },
    });
    world.mollie.notes.replaceUnknownTool();
    world.mollie.notes.revealExtraTool();
    await world.service.check(row.id);
    const refreshed = world.service.view().integrations.find((entry) => entry.id === row.id);
    expect(refreshed?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL_ACTION)).toMatchObject({
      effect: "changes",
      enabled: false,
      rule: "never",
      tool: MOLLIE_UNKNOWN_TOOL_REPLACEMENT,
    });
    expect(() =>
      world.service.configure(row.id, {
        actions: { [MOLLIE_UNKNOWN_TOOL_ACTION]: true },
        actionTools: { [MOLLIE_UNKNOWN_TOOL_ACTION]: MOLLIE_UNKNOWN_TOOL },
      }),
    ).toThrow(/changed since Settings showed it/i);
    expect(refreshed?.actions.find((a) => a.name === MOLLIE_REFRESH_TOOL)).toMatchObject({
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
  });
});
