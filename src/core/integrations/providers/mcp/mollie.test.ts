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
 * Sign in again / renewal / saved-grant scope enforcement, neutral browser
 * return page, connection-ref + tool-identity startsOff persistence with
 * authoritative Off, and the paired-view chip gate.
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

async function mollieWorld(options?: {
  grant?: string | (() => string | undefined);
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

  it("pins the 16 tool-backed .read scopes with zero .write scopes and validates grants", () => {
    expect(MOLLIE_READ_SCOPES).toHaveLength(16);
    expect(MOLLIE_READ_SCOPES.every((scope) => scope.endsWith(".read"))).toBe(true);
    expect(MOLLIE_READ_SCOPES).not.toContain("onboarding.read");
    expect(MOLLIE_READ_SCOPES).not.toContain("pricing-rates.read");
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
    expect(isVerifiedMollieReadOnlyScope("onboarding.read")).toBe(false);
  });

  it("connects with RFC 7591 public client, neutral return page, pinned read scopes, mcp-data fence, and non-read/unknown tools off", async () => {
    const world = await mollieWorld();
    await world.add();

    // Lock 1: registration request actually sent token_endpoint_auth_method: none and pinned read scopes.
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

    // Lock 3: known read tools read and start enabled (ask); write & unknown tools change and start off.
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
    expect(byName[MOLLIE_UNKNOWN_TOOL]).toEqual({
      effect: "changes",
      enabled: false,
      rule: "never",
    });

    // Calling a switched-off write or unknown tool is refused without reaching the server.
    const refusedWrite = await world.call("create_payment", { amount: "10.00", description: "x" });
    expect(refusedWrite.refused).toBe("refused");
    const refusedUnknown = await world.call(MOLLIE_UNKNOWN_TOOL, {});
    expect(refusedUnknown.refused).toBe("refused");
    expect(world.mollie.notes.calls).toEqual([]);

    // Lock 4: allowing a read tool returns its answer fenced as mcp-data.
    world.service.setRule(row.id, "list_payments", true, row.runsRevision);
    const readAnswer = await world.call("list_payments", {});
    expect(readAnswer).toEqual({ text: expect.stringContaining("mcp-data") });
    expect(readAnswer.text).toContain("tr_7UhSN1zuXS");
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

  it("keeps unchanged custody on Sign in again refusal, accepts omitted scope on renewal from a verified grant, and refuses .write on renewal", async () => {
    let nextGrant: string | undefined;
    const world = await mollieWorld({ grant: () => nextGrant, lifetime: 60 });
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!row) throw new Error("Mollie row missing");
    const custodyBefore = (await world.secrets.entries()).map((e) => ({
      ref: e.ref,
      updatedAt: e.updatedAt,
    }));

    // Sign in again with a .write grant is refused without touching the existing Secrets entry.
    nextGrant = "payments.read refunds.write";
    await expect(world.service.signInAgain(row.id)).rejects.toThrow(
      m.integrationsMollieWriteScopeRefused({ scopes: "refunds.write" }),
    );
    expect(world.mollie.scopesAsked).toEqual([
      MOLLIE_READ_SCOPES.join(" "),
      MOLLIE_READ_SCOPES.join(" "),
    ]);
    const custodyAfter = (await world.secrets.entries()).map((e) => ({
      ref: e.ref,
      updatedAt: e.updatedAt,
    }));
    expect(custodyAfter).toEqual(custodyBefore);

    // Renewal omitting scope succeeds when the saved grant is already verified read-only.
    world.service.setRule(row.id, "get_balance", true, row.runsRevision);
    world.advance(120_000);
    nextGrant = "";
    const okRenewed = await world.call("get_balance", {});
    expect(okRenewed.refused).toBeUndefined();
    expect(okRenewed.text).toContain("bal_gVMhHKqSSRYJyPsuoPNFH");

    // Renewal returning a .write scope is refused and marks the row needs_reauth.
    world.advance(120_000);
    nextGrant = "balances.read balances.write";
    const badRenewed = await world.call("get_balance", {});
    expect(badRenewed.refused).toBe("refused");
    const after = world.service.view().integrations.find((entry) => entry.id === row.id);
    expect(after?.health).toBe("needs_reauth");
  });

  it("requires reauthorization before using a pre-existing generic Mollie sign-in without a verified read-only scope", async () => {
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

    // Reopen over the same folder: the unverified saved sign-in is marked needs_reauth and never used.
    const reopened = await mollieWorld({
      root: world.root,
      secrets: world.secrets,
      mollie: world.mollie,
    });
    const reopenedRow = reopened.service
      .view()
      .integrations.find((entry) => entry.name === MOLLIE_NAME);
    expect(reopenedRow?.health).toBe("needs_reauth");
    const refused = await reopened.call("list_payments", {});
    expect(refused.refused).toBe("refused");
    expect(world.mollie.notes.calls).toEqual([]);
  });

  it("binds startsOff opt-ins to connection ref and tool identity, keeps Off authoritative, and starts refreshed unknown tools off", async () => {
    const world = await mollieWorld();
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!row) throw new Error("Mollie row missing");

    // Opting in stores tool identity under the connection ref in actions-on.json, never in settings.json.
    world.service.configure(row.id, { actions: { [MOLLIE_UNKNOWN_TOOL]: true } });
    const afterOn = world.service.view().integrations.find((entry) => entry.id === row.id);
    expect(afterOn?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL)?.enabled).toBe(true);
    const rawSettings = JSON.parse(readFileSync(join(world.root, "settings.json"), "utf8"));
    expect(rawSettings[row.id]?.on).toBeUndefined();
    const rawOn = JSON.parse(readFileSync(join(world.root, "actions-on.json"), "utf8"));
    const refs = Object.keys(rawOn);
    expect(refs).toHaveLength(1);
    const ref = refs[0];
    if (!ref) throw new Error("Connection ref missing");
    expect(ref).not.toBe(row.id);
    expect(rawOn[ref]).toEqual([MOLLIE_UNKNOWN_TOOL]);

    // An explicit `off` written in settings.json (e.g. by an older build) overrides actions-on.json.
    const withOff = {
      ...rawSettings,
      [row.id]: { ...(rawSettings[row.id] ?? {}), off: [MOLLIE_UNKNOWN_TOOL] },
    };
    writeFileSync(join(world.root, "settings.json"), JSON.stringify(withOff, null, 2));
    const afterExplicitOff = world.service.view().integrations.find((entry) => entry.id === row.id);
    expect(afterExplicitOff?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL)?.enabled).toBe(
      false,
    );

    // Turning it back on clears the explicit off; removing and re-adding Mollie creates a new ref so it starts off again.
    world.service.configure(row.id, { actions: { [MOLLIE_UNKNOWN_TOOL]: true } });
    expect(
      world.service
        .view()
        .integrations.find((entry) => entry.id === row.id)
        ?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL)?.enabled,
    ).toBe(true);
    await world.service.remove(row.id);
    await world.add();
    const readded = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    expect(readded?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL)?.enabled).toBe(false);

    // A newly added unknown tool on refresh starts switched off too.
    world.mollie.notes.revealExtraTool();
    if (!readded) throw new Error("Re-added Mollie row missing");
    await world.service.check(readded.id);
    const refreshed = world.service.view().integrations.find((entry) => entry.id === readded.id);
    const added = refreshed?.actions.find((a) => a.name === MOLLIE_REFRESH_TOOL);
    expect(added).toMatchObject({ effect: "changes", enabled: false, rule: "never" });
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
