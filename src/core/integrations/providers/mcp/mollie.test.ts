import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import {
  isMollieAddress,
  MOLLIE_MCP_ADDRESS,
  MOLLIE_NAME,
  MOLLIE_READ_SCOPES,
  mollieWriteScopes,
} from "@shared/mollie";
import { thisMacSchema } from "@shared/thisMac";
import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import {
  MOLLIE_REFRESH_TOOL,
  MOLLIE_UNKNOWN_TOOL,
  serveMollie,
} from "../../../../../tests/helpers/mollieStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { MOLLIE_CONNECTOR } from "../../../connection/cardCompatibility";
import { listsChange } from "../../../connection/contractChanges";
import { hostEnv } from "../../../hostEnv";
import { atUtilityQos } from "../../../utilityQos";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import { mcpIntegration } from "./mcpIntegration";
import { MOLLIE_TOOL_EFFECTS, mollieEffect, mollieStartsOff } from "./mollie";

/**
 * Built-in read-only Mollie connector (docs/integrations.md, "Mollie"; INA-143
 * part 1, mollie_shape: hosted-pick): verifies all four read-only locks,
 * Sign in again / renewal scope enforcement, startsOff persistence without
 * breaking older settings.json readers, and the paired-view contract gate.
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
}) {
  const root = scratchDir("mcp-mollie-");
  const secrets = integrationKeys();
  const mollie = await serveMollie(options);
  let clock = Date.parse("2026-12-18T10:00:00Z");
  let browsed: Promise<string> | undefined;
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
      browsed = mollie.browse(page);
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
  closing.push(
    () => mollie.close(),
    () => integrations.dispose(),
  );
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

  it("pins all 37 .read scopes with zero .write scopes and detects any .write scope", () => {
    expect(MOLLIE_READ_SCOPES).toHaveLength(37);
    expect(MOLLIE_READ_SCOPES.every((scope) => scope.endsWith(".read"))).toBe(true);
    expect(mollieWriteScopes(MOLLIE_READ_SCOPES.join(" "))).toEqual([]);
    expect(mollieWriteScopes("payments.read payments.write refunds.WRITE")).toEqual([
      "payments.write",
      "refunds.WRITE",
    ]);
  });

  it("connects with RFC 7591 public client and pinned read scopes, fences answers as mcp-data, and starts non-read/unknown tools off", async () => {
    const world = await mollieWorld();
    await world.add();

    // Lock 1: requested scopes are exactly MOLLIE_READ_SCOPES, zero .write scopes.
    expect(world.mollie.scopesAsked).toEqual([MOLLIE_READ_SCOPES.join(" ")]);
    expect(world.mollie.clients.size).toBe(1);
    expect([...world.mollie.clients.values()][0]?.secret).toBeUndefined();

    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    expect(row).toBeDefined();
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
    expect(readAnswer.refused).toBeUndefined();
    expect(readAnswer.text).toContain("mcp-data");
    expect(readAnswer.text).toContain("tr_7UhSN1zuXS");
    expect(world.mollie.notes.calls).toEqual(["list_payments"]);
  });

  it("refuses sign-in and keeps nothing when the token answer grants any .write scope", async () => {
    const world = await mollieWorld({ grant: "payments.read payments.write" });
    await expect(world.add()).rejects.toThrow(
      m.integrationsMollieWriteScopeRefused({ scopes: "payments.write" }),
    );

    expect(world.service.view().integrations).toHaveLength(0);
    expect(await world.secrets.entries()).toHaveLength(0);
    expect(existsSync(join(world.root, "mcp.json"))).toBe(false);
    expect(existsSync(join(world.root, "mcp-sign-ins.json"))).toBe(false);
  });

  it("keeps the exact read-scope list on Sign in again and refuses .write grants on Sign in again or renewal", async () => {
    let nextGrant: string | undefined;
    const world = await mollieWorld({ grant: () => nextGrant, lifetime: 60 });
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!row) throw new Error("Mollie row missing");
    const secretsBefore = (await world.secrets.entries()).length;

    // Sign in again with a .write grant is refused without replacing the existing sign-in.
    nextGrant = "payments.read refunds.write";
    await expect(world.service.signInAgain(row.id)).rejects.toThrow(
      m.integrationsMollieWriteScopeRefused({ scopes: "refunds.write" }),
    );
    expect(world.mollie.scopesAsked).toEqual([
      MOLLIE_READ_SCOPES.join(" "),
      MOLLIE_READ_SCOPES.join(" "),
    ]);
    expect((await world.secrets.entries()).length).toBe(secretsBefore);

    // Renewal returning a .write scope is refused and marks the row needs_reauth.
    world.service.setRule(row.id, "get_balance", true, row.runsRevision);
    world.advance(120_000);
    nextGrant = "balances.read balances.write";
    const renewed = await world.call("get_balance", {});
    expect(renewed.refused).toBe("refused");
    const after = world.service.view().integrations.find((entry) => entry.id === row.id);
    expect(after?.health).toBe("needs_reauth");
  });

  it("persists enabled startsOff actions in actions-on.json without adding unknown fields to settings.json, and keeps newly discovered unknown tools off", async () => {
    const world = await mollieWorld();
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === MOLLIE_NAME);
    if (!row) throw new Error("Mollie row missing");

    // Explicitly turning on a startsOff action stores it in actions-on.json, not settings.json.
    world.service.configure(row.id, { actions: { [MOLLIE_UNKNOWN_TOOL]: true } });
    const afterOn = world.service.view().integrations.find((entry) => entry.id === row.id);
    expect(afterOn?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL)?.enabled).toBe(true);
    const rawSettings = JSON.parse(readFileSync(join(world.root, "settings.json"), "utf8"));
    expect(rawSettings[row.id]).not.toHaveProperty("on");
    const rawOn = JSON.parse(readFileSync(join(world.root, "actions-on.json"), "utf8"));
    expect(rawOn[row.id]).toEqual([MOLLIE_UNKNOWN_TOOL]);

    // Turning it back off clears it cleanly.
    world.service.configure(row.id, { actions: { [MOLLIE_UNKNOWN_TOOL]: false } });
    expect(
      world.service
        .view()
        .integrations.find((entry) => entry.id === row.id)
        ?.actions.find((a) => a.name === MOLLIE_UNKNOWN_TOOL)?.enabled,
    ).toBe(false);

    // A newly added unknown tool on refresh starts switched off too.
    world.mollie.notes.revealExtraTool();
    await world.service.check(row.id);
    const refreshed = world.service.view().integrations.find((entry) => entry.id === row.id);
    const added = refreshed?.actions.find((a) => a.name === MOLLIE_REFRESH_TOOL);
    expect(added).toMatchObject({ effect: "changes", enabled: false, rule: "never" });
  });

  it("gates the Mollie chip on the mollie-connector contract change for paired views", () => {
    expect(listsChange([MOLLIE_CONNECTOR], MOLLIE_CONNECTOR)).toBe(true);
    expect(listsChange(["outlook-connector"], MOLLIE_CONNECTOR)).toBe(false);
    const parsed = thisMacSchema.parse({
      role: "view",
      deviceId: "view-1",
      name: "Paired Mac",
      address: "127.0.0.1:41234",
      joinedAt: 1,
      contact: "in-reach",
      readOnly: null,
      heardAt: 1,
      caughtUp: 0,
      mollieConnector: true,
    });
    expect(parsed.role === "view" && parsed.mollieConnector).toBe(true);
    expect(MOLLIE_TOOL_EFFECTS.list_payments).toBe("reads");
    expect(mollieEffect("create_payment")).toBe("changes");
    expect(mollieStartsOff("list_payments")).toBe(false);
    expect(mollieStartsOff("create_payment")).toBe(true);
  });
});
