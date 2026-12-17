import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { OUTLOOK_DATA_FENCE, OUTLOOK_TOOLS, outlookRunsFor } from "@shared/outlook";
import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import {
  type OutlookStandIn,
  startOutlookStandIn,
} from "../../../../../tests/helpers/outlookStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { forkChildProcess } from "../../../sql/forkChildProcess";
import { atUtilityQos } from "../../../utilityQos";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import { NO_LASTING_YES } from "../../yeses";
import { mcpIntegration } from "./mcpIntegration";
import { OutlookChildTransport } from "./outlookTransport";

/**
 * End-to-end lifecycle tests for the local Outlook read-and-draft connector
 * through real IntegrationsService, real mcpIntegration, real ProtectedSecrets
 * custody, real spawned outlookMcpProcess.ts child process, and local
 * stand-in Microsoft Entra + Graph v1.0 servers (INA-37 / SCR-149).
 */

vi.setConfig({ testTimeout: 20_000 });

vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const OUTLOOK_CHILD_ENTRY = fileURLToPath(new URL("./outlookMcpProcess.ts", import.meta.url));
const REASON = "Check inbox and draft a reply without recipients.";

const closing: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

async function outlookWorld(
  options: {
    root?: string;
    standIn?: OutlookStandIn;
    secrets?: ReturnType<typeof integrationKeys>;
    clockStart?: number;
    alwaysInsideJob?: boolean;
  } = {},
) {
  const root = options.root ?? scratchDir("mcp-outlook-");
  const standIn = options.standIn ?? (await startOutlookStandIn());
  if (!options.standIn) closing.push(() => standIn.close());
  const secrets = options.secrets ?? integrationKeys();
  let clock = options.clockStart ?? Date.parse("2026-12-16T10:00:00Z");
  let browsed: Promise<{ status: number; body: string }> | undefined;
  let service: IntegrationsService | undefined;
  const kept = new Map<string, IntegrationAsk>();
  const allowances = new Map<string, IntegrationAllowance[]>();
  const spawnedPids: number[] = [];

  const baseSpawner = forkChildProcess(OUTLOOK_CHILD_ENTRY);
  const spawner = {
    spawn: () => {
      const child = baseSpawner.spawn();
      if (child.pid) spawnedPids.push(child.pid);
      return child;
    },
  };

  const binding = mcpIntegration({
    root,
    env: () => hostEnv(),
    belowUi: (file, args) => atUtilityQos(file, args),
    cwd: () => root,
    version: "0.0.0-test",
    changed: () => service?.changed(),
    keys: secrets.keys,
    open: async (page) => {
      browsed = standIn.completeAuthorize(page);
    },
    now: () => clock,
    outlookProcess: spawner,
    outlookAuthUrl: standIn.origin,
    outlookGraphUrl: standIn.origin,
  });

  const integrations = new IntegrationsService({
    bindings: [binding],
    store: new IntegrationSettingsStore(root),
    now: () => clock,
    ...(options.alwaysInsideJob
      ? {
          jobs: {
            models: () => ({
              allowsUse: () => true,
              switchMark: () => 1,
              decide: async () => ({
                job: { outcome: "answered", value: "inside", version: "test" },
              }),
            }),
            note: () => {},
          },
        }
      : {}),
    asks: {
      keep: (_taskId, ask) => {
        kept.set(ask.id, ask);
      },
      present: () => {},
      take: (_taskId, id) => {
        const ask = kept.get(id);
        if (!ask || ask.sentAt !== undefined) return { refused: "already taken or absent" };
        ask.sentAt = clock;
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
  closing.push(() => integrations.dispose());

  const connectWork = async (name = "Outlook") => {
    const added = await integrations.add(
      "mcp",
      { name, runs: outlookRunsFor({ mailboxType: "work", tenantId: standIn.workTenantId }) },
      true,
      undefined,
      { clientId: standIn.clientId },
    );
    await browsed;
    return added;
  };

  const latestAsk = () => {
    const ask = [...kept.values()].at(-1);
    if (!ask) throw new Error("expected an integration ask");
    return ask;
  };

  return {
    root,
    standIn,
    secrets,
    integrations,
    kept,
    allowances,
    spawnedPids,
    connectWork,
    latestAsk,
    advance: (ms: number) => {
      clock += ms;
    },
    waitBrowsed: () => browsed,
  };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("Outlook local connector end-to-end lifecycle (SCR-149)", () => {
  it("connects without a client secret, fences reads, refuses draft standing grants and inside-job bypass, handles uncertain draft writes without retry, and leaks zero tokens", async () => {
    const world = await outlookWorld({ alwaysInsideJob: true });

    // Passing a client secret for Outlook public-client flow is rejected.
    await expect(
      world.integrations.add(
        "mcp",
        {
          name: "Outlook",
          runs: outlookRunsFor({ mailboxType: "work", tenantId: world.standIn.workTenantId }),
        },
        true,
        undefined,
        { clientId: world.standIn.clientId, clientSecret: "should-never-be-accepted" },
      ),
    ).rejects.toThrow(/no client secret/i);

    const added = await world.connectWork();
    const row = added.view.integrations.find((entry) => entry.id === added.id);
    expect(row).toBeDefined();
    expect(row?.account).toBe(world.standIn.account);
    expect(row?.signIn).toBe(true);
    expect(row?.runsAt).toEqual({ kind: "program" });
    expect(row?.runsRevision).toBeUndefined();
    expect(row?.actions.map((a) => [a.name, a.effect, a.rule])).toEqual([
      ["list_mail", "reads", "ask"],
      ["read_mail", "reads", "ask"],
      ["create_draft", "changes", "ask"],
    ]);

    // Persisted files never store access or refresh tokens.
    const diskText =
      readFileSync(join(world.root, "mcp.json"), "utf8") +
      readFileSync(join(world.root, "outlook-sign-ins.json"), "utf8");
    for (const token of [
      ...world.standIn.issuedAccessTokens,
      ...world.standIn.issuedRefreshTokens,
    ]) {
      expect(diskText).not.toContain(token);
    }
    expect((await world.secrets.entries()).length).toBe(1);

    // Editing runs on a built-in Outlook row is refused.
    await expect(
      world.integrations.editRuns(added.id, "node -e 'console.log(1)'"),
    ).rejects.toThrow();

    // Read inbox: asks first, runs on Only this time, returns fenced untrusted data with zero token leakage.
    const listHeld = await world.integrations
      .forTask("task-1")
      .call("Outlook", "list_mail", { folder: "inbox", limit: 5 }, undefined, REASON);
    expect(listHeld.refused).toBe("refused");
    expect(listHeld.text).toMatch(/asks the captain/i);
    const listAsk = world.latestAsk();
    const listSent = await world.integrations.sendAsk("task-1", listAsk.id, "once");
    expect(listSent.ok).toBe(true);
    expect(listSent.answer).toContain(`[[${OUTLOOK_DATA_FENCE} fence=`);
    expect(listSent.answer).toContain(`[[/${OUTLOOK_DATA_FENCE} fence=`);
    expect(listSent.answer).toContain("Q4 Project Sync");
    for (const token of [
      ...world.standIn.issuedAccessTokens,
      ...world.standIn.issuedRefreshTokens,
    ]) {
      expect(listSent.answer).not.toContain(token);
    }

    // Seed an existing task allowance on list_mail to prove insideJob NEVER passes create_draft.
    const draftCallsBefore = () =>
      world.standIn.graphRequests.filter(
        (r) => r.method === "POST" && r.url === "/v1.0/me/messages",
      ).length;

    // Attempt forbidden recipient field on create_draft: rejected before any ask or Graph call.
    const badDraft = await world.integrations
      .forTask("task-1")
      .call(
        "Outlook",
        "create_draft",
        { subject: "Hi", body: "Nope", toRecipients: [{ emailAddress: { address: "x@y.com" } }] },
        undefined,
        REASON,
      );
    expect(badDraft.refused).toBe("invalid");
    expect(draftCallsBefore()).toBe(0);

    // Valid create_draft holds for approval; declining creates zero drafts.
    await world.integrations
      .forTask("task-1")
      .call("Outlook", "create_draft", { subject: "Pilot 1", body: "Body 1" }, undefined, REASON);
    const denyAsk = world.latestAsk();
    expect(denyAsk.always).toBe("none");
    const denied = await world.integrations.sendAsk("task-1", denyAsk.id, "deny");
    expect(denied.ok).toBe(false);
    expect(draftCallsBefore()).toBe(0);

    // Attempting Always allow on create_draft is refused and creates zero drafts.
    await world.integrations
      .forTask("task-1")
      .call("Outlook", "create_draft", { subject: "Pilot 2", body: "Body 2" }, undefined, REASON);
    const alwaysAsk = world.latestAsk();
    expect(alwaysAsk.always).toBe("none");
    const alwaysRefused = await world.integrations.sendAsk("task-1", alwaysAsk.id, "always");
    expect(alwaysRefused.ok).toBe(false);
    expect(alwaysRefused.outcome).toEqual({ kind: "refused", why: NO_LASTING_YES });
    expect(draftCallsBefore()).toBe(0);

    // Approving with Only this time executes once and saves a recipient-free draft.
    await world.integrations
      .forTask("task-1")
      .call(
        "Outlook",
        "create_draft",
        { subject: "Pilot OK", body: "Plain draft." },
        undefined,
        REASON,
      );
    const okAsk = world.latestAsk();
    const okSent = await world.integrations.sendAsk("task-1", okAsk.id, "once");
    expect(okSent.ok).toBe(true);
    expect(draftCallsBefore()).toBe(1);
    expect(okSent.answer).toContain("AAMkDraftCreated1=");

    // A second draft with different content still asks even if the task previously allowed a different draft.
    await world.integrations
      .forTask("task-1")
      .call("Outlook", "create_draft", { subject: "Draft A", body: "Body A" }, undefined, REASON);
    const taskYesAsk = world.latestAsk();
    const taskYesSent = await world.integrations.sendAsk("task-1", taskYesAsk.id, "task");
    expect(taskYesSent.ok).toBe(true);
    expect(draftCallsBefore()).toBe(2);

    // Different draft MUST still ask (exact-call scope, and insideJob does not pass it).
    await world.integrations
      .forTask("task-1")
      .call("Outlook", "create_draft", { subject: "Draft B", body: "Body B" }, undefined, REASON);
    expect(world.latestAsk().input).toContain("Draft B");
    expect(draftCallsBefore()).toBe(2);

    // Uncertain network drop on create_draft -> unknown outcome, exactly 1 POST, zero retry.
    world.standIn.faults.dropNextDraft = true;
    const dropAsk = world.latestAsk();
    const dropSent = await world.integrations.sendAsk("task-1", dropAsk.id, "once");
    expect(dropSent.ok).toBe(false);
    expect(dropSent.outcome.kind).toBe("unknown");
    expect(draftCallsBefore()).toBe(3);
    expect(world.standIn.forbiddenGraphRequests).toEqual([]);
  });

  it("rotates refresh tokens in Secrets, blocks locked Secrets and account switches, survives restart, recovers via Sign in again, and cleans up on disconnect", async () => {
    const world = await outlookWorld();
    const added = await world.connectWork();
    const firstRefresh = world.standIn.issuedRefreshTokens[0] as string;
    expect(firstRefresh).toBeTruthy();

    // Expire access token -> next read renews via Secrets broker and rotates refresh token in place.
    world.standIn.expireAccessTokens();
    await world.integrations
      .forTask("task-2")
      .call("Outlook", "read_mail", { message_id: "AAMkInboxMsg001=" }, undefined, REASON);
    const readSent = await world.integrations.sendAsk("task-2", world.latestAsk().id, "once");
    expect(readSent.ok).toBe(true);
    expect(readSent.answer).toContain("Agenda: Q4 timeline & review.");
    expect(world.standIn.issuedRefreshTokens.length).toBe(2);
    expect(world.standIn.activeRefreshTokens.has(firstRefresh)).toBe(false);
    expect((await world.secrets.entries()).length).toBe(1);

    // Locked Secrets stops calls on renewal (tested across a fresh locked Secrets controller).
    world.standIn.expireAccessTokens();
    await world.integrations.dispose();
    world.secrets.custody.state = "locked";
    world.secrets.restart();
    const whileLocked = await outlookWorld({
      root: world.root,
      standIn: world.standIn,
      secrets: world.secrets,
    });
    await whileLocked.integrations
      .forTask("task-2")
      .call("Outlook", "list_mail", { folder: "drafts" }, undefined, REASON);
    const lockedSent = await whileLocked.integrations.sendAsk(
      "task-2",
      whileLocked.latestAsk().id,
      "once",
    );
    expect(lockedSent.ok).toBe(false);
    expect(lockedSent.outcome.kind).toBe("refused");
    expect((lockedSent.outcome as { why: string }).why).toMatch(/Secrets is locked/i);
    await whileLocked.integrations.dispose();

    // Unlock Secrets and restart core + Secrets over the same root directory.
    world.secrets.custody.state = "open";
    world.secrets.restart();

    const restarted = await outlookWorld({
      root: world.root,
      standIn: world.standIn,
      secrets: world.secrets,
    });
    const reloadedRow = restarted.integrations
      .view()
      .integrations.find((entry) => entry.id === added.id);
    expect(reloadedRow?.account).toBe(world.standIn.account);

    await restarted.integrations
      .forTask("task-3")
      .call("Outlook", "list_mail", { folder: "sentitems" }, undefined, REASON);
    const afterRestart = await restarted.integrations.sendAsk(
      "task-3",
      restarted.latestAsk().id,
      "once",
    );
    expect(afterRestart.ok).toBe(true);
    expect(afterRestart.answer).toContain("Architecture review");
    expect(restarted.standIn.issuedRefreshTokens.length).toBe(3);

    // Account mismatch on renewal fails closed and marks needs_reauth.
    restarted.standIn.expireAccessTokens();
    restarted.standIn.faults.idTokenOverrides = { oid: "oid-switched-account" };
    await restarted.integrations
      .forTask("task-3")
      .call("Outlook", "list_mail", { folder: "inbox" }, undefined, REASON);
    const mismatchSent = await restarted.integrations.sendAsk(
      "task-3",
      restarted.latestAsk().id,
      "once",
    );
    expect(mismatchSent.ok).toBe(false);
    expect(
      restarted.integrations.view().integrations.find((entry) => entry.id === added.id)?.health,
    ).toBe("needs_reauth");

    // Sign in again restores health: ok (with original account).
    restarted.standIn.faults.idTokenOverrides = undefined;
    await restarted.integrations.signInAgain(added.id);
    await restarted.waitBrowsed();
    expect(
      restarted.integrations.view().integrations.find((entry) => entry.id === added.id)?.health,
    ).toBe("ok");

    // Revoked consent on Microsoft -> marks needs_reauth on renewal.
    restarted.standIn.revokeAll();
    await restarted.integrations
      .forTask("task-3")
      .call("Outlook", "list_mail", { folder: "inbox" }, undefined, REASON);
    const revokedSent = await restarted.integrations.sendAsk(
      "task-3",
      restarted.latestAsk().id,
      "once",
    );
    expect(revokedSent.ok).toBe(false);
    expect(
      restarted.integrations.view().integrations.find((entry) => entry.id === added.id)?.health,
    ).toBe("needs_reauth");

    // Disconnect stops child process and clears hidden Secrets entry and saved sign-in.
    const lastPid = restarted.spawnedPids.at(-1);
    await restarted.integrations.remove(added.id);
    expect(restarted.integrations.view().integrations).toEqual([]);
    expect((await restarted.secrets.entries()).length).toBe(0);
    expect(JSON.parse(readFileSync(join(world.root, "outlook-sign-ins.json"), "utf8"))).toEqual({
      signIns: [],
    });
    if (lastPid !== undefined) {
      // Wait briefly for kernel exit cleanup.
      const deadline = Date.now() + 2000;
      while (isPidAlive(lastPid) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(isPidAlive(lastPid)).toBe(false);
    }
    expect(restarted.standIn.forbiddenGraphRequests).toEqual([]);
  });

  it("lists exact 3 tools over standalone stdio and fails closed on tools/call with no bound parent bridge", async () => {
    const child = spawn(process.execPath, [OUTLOOK_CHILD_ENTRY], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: hostEnv().PATH ?? "" },
    });
    const responses: Record<string, unknown>[] = [];
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) responses.push(JSON.parse(line) as Record<string, unknown>);
        nl = buffer.indexOf("\n");
      }
    });

    const waitFor = async (count: number) => {
      const deadline = Date.now() + 5000;
      while (responses.length < count && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(responses.length).toBeGreaterThanOrEqual(count);
      return responses[count - 1] as Record<string, unknown>;
    };

    try {
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } })}\n`,
      );
      const init = await waitFor(1);
      expect((init.result as { serverInfo?: { name?: string } }).serverInfo?.name).toBe(
        "infinitary-outlook-mcp",
      );

      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
      const listed = await waitFor(2);
      const tools = (listed.result as { tools: { name: string }[] }).tools;
      expect(tools.map((tool) => tool.name)).toEqual([...OUTLOOK_TOOLS]);

      // Calling a tool standalone without a bound parent bridge MUST fail closed.
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_mail", arguments: { folder: "inbox" } } })}\n`,
      );
      const call = await waitFor(3);
      const result = call.result as { isError?: boolean; content?: { text?: string }[] };
      expect(result.isError).toBe(true);
      expect(result.content?.[0]?.text).toMatch(/bound credential bridge/i);
    } finally {
      child.kill();
    }
  });

  it("enforces exact 3 tools and rejects forbidden tools and arguments inside the bound child before reaching the bridge", async () => {
    const bridgeCalls: { op: string; input: unknown }[] = [];
    const transport = new OutlookChildTransport(
      forkChildProcess(OUTLOOK_CHILD_ENTRY),
      async (op, input) => {
        bridgeCalls.push({ op, input });
        return { ok: true, text: JSON.stringify({ op, ok: true }) };
      },
    );
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["list_mail", "read_mail", "create_draft"]);
      expect(tools.find((t) => t.name === "list_mail")?.annotations?.readOnlyHint).toBe(true);
      expect(tools.find((t) => t.name === "read_mail")?.annotations?.readOnlyHint).toBe(true);
      expect(tools.find((t) => t.name === "create_draft")?.annotations?.readOnlyHint).toBe(false);

      // Forbidden tools rejected in child, never reach bridge
      for (const badTool of [
        "send_mail",
        "reply_mail",
        "forward_mail",
        "delete_mail",
        "edit_mail",
      ]) {
        const res = await client.callTool({ name: badTool, arguments: {} });
        expect(res.isError).toBe(true);
      }
      // Forbidden recipient/attachment arguments rejected in child, never reach bridge
      const badDraft = await client.callTool({
        name: "create_draft",
        arguments: { subject: "Hi", body: "Hello", toRecipients: ["a@b.com"] },
      });
      expect(badDraft.isError).toBe(true);
      expect(bridgeCalls).toEqual([]);

      // Valid call crosses the private bridge
      const ok = await client.callTool({
        name: "list_mail",
        arguments: { folder: "drafts", limit: 3 },
      });
      expect(ok.isError).not.toBe(true);
      expect(bridgeCalls).toEqual([
        { op: "list_mail", input: { folder: "drafts", limit: 3, skip: 0 } },
      ]);
    } finally {
      await client.close();
    }
  });
});
