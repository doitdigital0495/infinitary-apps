import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import {
  OUTLOOK_DATA_FENCE,
  OUTLOOK_TOOLS,
  type OutlookArea,
  outlookRunsFor,
} from "@shared/outlook";
import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { bundleOutlookMcpProcess } from "../../../../../tests/helpers/outlookMcpBundle";
import {
  AGENDA_PDF,
  type OutlookStandIn,
  startOutlookStandIn,
} from "../../../../../tests/helpers/outlookStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { integrationApprovalCard } from "../../../orchestrator/integrationApprovalCard";
import { forkChildProcess } from "../../../sql/forkChildProcess";
import { atUtilityQos } from "../../../utilityQos";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import { NO_LASTING_YES, NO_TASK_YES } from "../../yeses";
import { mcpIntegration } from "./mcpIntegration";
import { OutlookChildTransport } from "./outlookTransport";

/**
 * End-to-end lifecycle tests for the local Outlook read-and-draft connector
 * through real IntegrationsService, real mcpIntegration, real ProtectedSecrets
 * custody, the bundled outlookMcpProcess child process, and local stand-in
 * Microsoft Entra + Graph v1.0 servers.
 */

vi.setConfig({ testTimeout: 20_000 });

vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

let outlookChildBundle = "";
const REASON = "Check inbox and draft a reply without recipients.";

beforeAll(async () => {
  outlookChildBundle = await bundleOutlookMcpProcess();
}, 60_000);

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
    areas?: OutlookArea[];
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

  const baseSpawner = forkChildProcess(outlookChildBundle);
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
    files: {
      refusal: () => undefined,
      save: async (_taskId, name, bytes) => {
        const path = join(root, name);
        writeFileSync(path, bytes);
        return { file: path, path };
      },
    },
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
      {
        name,
        runs: outlookRunsFor({
          mailboxType: "work",
          tenantId: standIn.workTenantId,
          areas: options.areas ?? [],
        }),
      },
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

describe("Outlook local connector end-to-end lifecycle", () => {
  it("connects without a client secret, fences reads, refuses draft standing/task/ask-ahead grants and inside-job bypass, handles uncertain draft writes without retry, and leaks zero tokens", async () => {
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
    expect(row?.runsRevision).toMatch(/^[0-9a-f]{64}$/);
    // Captain's ask: separate switches for each mail action (atomic actions). Reads and changes
    // ask; deletes, discarding a draft, automatic replies and rule changes start off (INA-426).
    expect(row?.actions.map((a) => a.name)).toEqual(OUTLOOK_TOOLS);
    const ruled = (rule: string) =>
      row?.actions.filter((a) => a.rule === rule).map((a) => a.name) ?? [];
    expect(ruled("never")).toEqual([
      "discard_draft",
      "delete_mail",
      "set_auto_reply",
      "turn_off_auto_reply",
      "create_rule",
      "update_rule",
      "delete_rule",
    ]);
    expect(ruled("ask")).toHaveLength(38);
    expect(ruled("allow")).toEqual([]);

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

    // Read inbox: asks first, approve with task allowance so task-1 holds an active list_mail grant
    // (proving insideJob screening still NEVER passes create_draft), and verify fenced untrusted output.
    const listHeld = await world.integrations
      .forTask("task-1")
      .call("Outlook", "list_mail", { folder: "inbox", limit: 5 }, undefined, REASON);
    expect(listHeld.refused).toBe("refused");
    expect(listHeld.text).toMatch(/asks the captain/i);
    const listAsk = world.latestAsk();
    const listSent = await world.integrations.sendAsk("task-1", listAsk.id, "task");
    expect(listSent.ok).toBe(true);
    expect(world.allowances.get("task-1")?.some((entry) => entry.action === "list_mail")).toBe(
      true,
    );
    expect(listSent.answer).toContain(`[[${OUTLOOK_DATA_FENCE} fence=`);
    expect(listSent.answer).toContain(`[[/${OUTLOOK_DATA_FENCE} fence=`);
    expect(listSent.answer).toContain("Q4 Project Sync");
    for (const token of [
      ...world.standIn.issuedAccessTokens,
      ...world.standIn.issuedRefreshTokens,
    ]) {
      expect(listSent.answer).not.toContain(token);
    }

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

    // Asking ahead for create_draft is refused and keeps no ask or allowance.
    const asksBeforeAhead = world.kept.size;
    const ahead = await world.integrations.forTask("task-1").ahead?.([
      {
        name: "Outlook",
        action: "create_draft",
        input: { subject: "Pilot ahead", body: "Should not be asked ahead." },
        reason: REASON,
      },
    ]);
    const aheadRows = (ahead?.data as { rows?: { state?: string; why?: string }[] } | undefined)
      ?.rows;
    expect(aheadRows?.[0]?.state).toBe("refused");
    expect(aheadRows?.[0]?.why).toMatch(/Only this time/i);
    expect(world.kept.size).toBe(asksBeforeAhead);
    expect(draftCallsBefore()).toBe(0);

    // Valid create_draft holds for approval; card offers ONLY Not now and Only this time; declining creates zero drafts.
    await world.integrations
      .forTask("task-1")
      .call("Outlook", "create_draft", { subject: "Pilot 1", body: "Body 1" }, undefined, REASON);
    const denyAsk = world.latestAsk();
    expect(denyAsk.always).toBe("none");
    expect(denyAsk.scope).toBeUndefined();
    const draftCard = integrationApprovalCard(denyAsk, { id: "task-1", title: "Outlook draft" });
    expect(draftCard.actions.map((action) => action.id)).toEqual(["deny", "once"]);
    const denied = await world.integrations.sendAsk("task-1", denyAsk.id, "deny");
    expect(denied.ok).toBe(false);
    expect(draftCallsBefore()).toBe(0);

    // Attempting Always allow on create_draft is refused and creates zero drafts.
    await world.integrations
      .forTask("task-1")
      .call("Outlook", "create_draft", { subject: "Pilot 2", body: "Body 2" }, undefined, REASON);
    const alwaysAsk = world.latestAsk();
    expect(alwaysAsk.always).toBe("none");
    expect(alwaysAsk.scope).toBeUndefined();
    const alwaysRefused = await world.integrations.sendAsk("task-1", alwaysAsk.id, "always");
    expect(alwaysRefused.ok).toBe(false);
    expect(alwaysRefused.outcome).toEqual({ kind: "refused", why: NO_LASTING_YES });
    expect(draftCallsBefore()).toBe(0);

    // Attempting Allow for this task on create_draft is ALSO refused and creates zero drafts.
    await world.integrations
      .forTask("task-1")
      .call("Outlook", "create_draft", { subject: "Draft A", body: "Body A" }, undefined, REASON);
    const taskYesAsk = world.latestAsk();
    expect(taskYesAsk.scope).toBeUndefined();
    const taskYesRefused = await world.integrations.sendAsk("task-1", taskYesAsk.id, "task");
    expect(taskYesRefused.ok).toBe(false);
    expect(taskYesRefused.outcome).toEqual({ kind: "refused", why: NO_TASK_YES });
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

    // Repeating the EXACT same draft in the same task STILL asks explicitly (no standing/task grant).
    const repeatHeld = await world.integrations
      .forTask("task-1")
      .call(
        "Outlook",
        "create_draft",
        { subject: "Pilot OK", body: "Plain draft." },
        undefined,
        REASON,
      );
    expect(repeatHeld.refused).toBe("refused");
    expect(world.latestAsk().id).not.toBe(okAsk.id);
    expect(draftCallsBefore()).toBe(1);

    // Uncertain network drop on create_draft -> unknown outcome, exactly 1 POST, zero retry.
    world.standIn.faults.dropNextDraft = true;
    const dropAsk = world.latestAsk();
    const dropSent = await world.integrations.sendAsk("task-1", dropAsk.id, "once");
    expect(dropSent.ok).toBe(false);
    expect(dropSent.outcome.kind).toBe("unknown");
    expect(draftCallsBefore()).toBe(2);
    expect(world.standIn.forbiddenGraphRequests).toEqual([]);
  });

  it("refuses Always allowed and Allow for this task on every draft action and on delete_mail, which asks every time", async () => {
    const world = await outlookWorld();
    const added = await world.connectWork();
    const row = world.integrations.view().integrations.find((entry) => entry.id === added.id);
    const deleteMail = row?.actions.find((action) => action.name === "delete_mail");
    expect(deleteMail?.enabled).toBe(false);
    world.integrations.configure(added.id, {
      actions: { delete_mail: true },
      actionTools: { delete_mail: deleteMail?.tool as string },
    });

    const message = "AAMkInboxMsg001=";
    const calls: [string, Record<string, unknown>][] = [
      ["reply_draft", { message_id: message, comment: "Thanks" }],
      ["forward_draft", { message_id: message, to: ["sam@contoso.example"] }],
      ["update_draft", { message_id: "AAMkDraftExisting1=", subject: "New subject" }],
      ["delete_mail", { message_id: message }],
    ];
    for (const [action, input] of calls) {
      for (const choice of ["always", "task"] as const) {
        await world.integrations
          .forTask("task-1")
          .call("Outlook", action, input, undefined, REASON);
        const ask = world.latestAsk();
        expect(ask.action, action).toBe(action);
        expect(ask.always, action).toBe("none");
        const refused = await world.integrations.sendAsk("task-1", ask.id, choice);
        expect(refused.ok, `${action} ${choice}`).toBe(false);
      }
    }
  });

  // INA-426: save_attachment works "as Drive's file download does": the file lands whole in the
  // task's hand-over folder, and the crew reads where it is, never what it holds.
  it("saves an attached file byte for byte through the connector's child, and answers only its facts", async () => {
    const world = await outlookWorld();
    await world.connectWork();
    const message = { message_id: "AAMkInboxMsg001=" };
    const input = { ...message, attachment_id: "AAMkAttachAgenda001=" };
    const crew = world.integrations.forTask("task-1");
    await crew.call("Outlook", "save_attachment", input, undefined, REASON);
    const saved = await world.integrations.sendAsk("task-1", world.latestAsk().id, "once");
    expect(saved.ok).toBe(true);
    const path = join(world.root, "Agenda.pdf");
    expect(readFileSync(path).equals(AGENDA_PDF)).toBe(true);
    expect(saved.answer).toContain(path);
    expect(saved.answer).toContain(`"size":${AGENDA_PDF.length}`);
    expect(saved.answer).not.toContain(AGENDA_PDF.toString("base64"));

    // The first mate has no hand-over folder, so nothing is read for it.
    const before = world.standIn.graphRequests.length;
    const forFirstMate = await world.integrations.call(
      { kind: "firstmate" },
      "Outlook",
      "save_attachment",
      input,
      REASON,
    );
    expect(forFirstMate.refused).toBe("refused");
    expect(forFirstMate.text).toContain("only a crewmate can call it");
    expect(world.standIn.graphRequests.length).toBe(before);
  });

  it("answers a call made by an earlier name as the action it became", async () => {
    const world = await outlookWorld({ areas: ["settings"] });
    await world.connectWork();
    const crew = world.integrations.forTask("task-1");
    await crew.call("Outlook", "read_mailbox_settings", {}, undefined, REASON);
    expect(world.latestAsk().action).toBe("read_auto_reply");
    const settings = await world.integrations.sendAsk("task-1", world.latestAsk().id, "once");
    expect(settings.answer).toContain('"status":"disabled"');
    // The old answer held two more parts, so this one names the actions that read them.
    expect(settings.answer).toContain("read_working_hours and read_language_and_time_zone");

    await crew.call("Outlook", "list_mail", { search: "agenda" }, undefined, REASON);
    expect(world.latestAsk().action).toBe("search_mail");
    const found = await world.integrations.sendAsk("task-1", world.latestAsk().id, "once");
    expect(found.answer).toContain("Q4 Project Sync");
    expect(found.answer).not.toContain("Architecture review");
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

  it("exits non-zero immediately when launched standalone without a bound parent IPC channel", async () => {
    const child = spawn(process.execPath, [outlookChildBundle], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: hostEnv().PATH ?? "" },
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    const code = await new Promise<number | null>((resolve) => {
      child.once("exit", resolve);
    });
    expect(code).not.toBe(0);
    expect(stdout).toBe("");
  });

  it("serves only the shared table's tools and rejects forbidden tools and arguments inside the bound child before reaching the bridge", async () => {
    const bridgeCalls: { op: string; input: unknown }[] = [];
    const transport = new OutlookChildTransport(
      forkChildProcess(outlookChildBundle),
      async (op, input) => {
        bridgeCalls.push({ op, input });
        return { ok: true, text: JSON.stringify({ op, ok: true }) };
      },
    );
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(OUTLOOK_TOOLS);
      expect(tools.find((t) => t.name === "list_mail")?.annotations?.readOnlyHint).toBe(true);
      expect(tools.find((t) => t.name === "read_mail")?.annotations?.readOnlyHint).toBe(true);
      expect(tools.find((t) => t.name === "create_draft")?.annotations?.readOnlyHint).toBe(false);

      // Forbidden tools rejected in child, never reach bridge
      for (const badTool of [
        "send_mail",
        "reply_mail",
        "forward_mail",
        "purge_mail",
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
