import * as m from "@shared/i18n/messages.generated";
import { type McpPolicy, NO_MCP_POLICY, policyEntryText } from "@shared/mcpPolicy";
import { outlookRunsFor } from "@shared/outlook";
import type { IntegrationAsk } from "@shared/writeAsk";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { bundleOutlookMcpProcess } from "../../../../../tests/helpers/outlookMcpBundle";
import {
  type OutlookStandIn,
  startOutlookStandIn,
} from "../../../../../tests/helpers/outlookStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { forkChildProcess } from "../../../sql/forkChildProcess";
import { atUtilityQos } from "../../../utilityQos";
import type { IntegrationCaller } from "../../binding";
import { serverBlockedWords, toolDeniedWords } from "../../heldWords";
import { IntegrationsService } from "../../service";
import { IntegrationSettingsStore } from "../../store";
import { mcpIntegration } from "./mcpIntegration";

/**
 * The fork's built-in Outlook connector under the administrator's
 * `allowedMcpServers` and `deniedMcpTools` (docs/managed-policy.md, "MCP
 * servers"). The captain's choice "Apply MCP policy to Outlook too (same as
 * Slack and Google)": Outlook follows the lists on add, sign in again, check,
 * the row and every call, and a stopped command's call is still never sent.
 */

vi.setConfig({ testTimeout: 10_000 });

vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const REASON = "Check the inbox and save a draft.";
const task = { kind: "task", taskId: "task-1" } as const;

let childBundle: string;
beforeAll(async () => {
  childBundle = await bundleOutlookMcpProcess();
});

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

const entries = (...list: object[]): string[] =>
  list.map((entry) => policyEntryText(entry) as string);

async function world() {
  const root = scratchDir("mcp-outlook-policy-");
  const standIn: OutlookStandIn = await startOutlookStandIn();
  closing.push(() => standIn.close());
  const secrets = integrationKeys();
  const runs = outlookRunsFor({ mailboxType: "work", tenantId: standIn.workTenantId });
  const command = ["infinitary-outlook-mcp", "--tenant", standIn.workTenantId];
  let home: McpPolicy = NO_MCP_POLICY;
  let forTask: McpPolicy | undefined;
  const policy = (caller?: IntegrationCaller) =>
    caller?.kind === "task" && forTask ? forTask : home;
  let browsed: Promise<unknown> | undefined;
  const pages: string[] = [];
  const kept = new Map<string, IntegrationAsk>();
  let service: IntegrationsService | undefined;
  const binding = mcpIntegration({
    root,
    env: () => hostEnv(),
    belowUi: (file, args) => atUtilityQos(file, args),
    cwd: () => root,
    version: "0.0.0-test",
    changed: () => service?.changed(),
    keys: secrets.keys,
    open: async (page) => {
      pages.push(page);
      browsed = standIn.completeAuthorize(page);
    },
    outlookProcess: forkChildProcess(childBundle),
    outlookAuthUrl: standIn.origin,
    outlookGraphUrl: standIn.origin,
    mcpPolicy: policy,
  });
  const integrations = new IntegrationsService({
    bindings: [binding],
    store: new IntegrationSettingsStore(root),
    mcpPolicy: policy,
    asks: {
      keep: (_taskId, ask) => {
        kept.set(ask.id, ask);
      },
      present: () => {},
      take: (_taskId, id) => {
        const ask = kept.get(id);
        return ask ? { ask } : { refused: "absent" };
      },
      record: () => {},
    },
  });
  service = integrations;
  closing.push(() => integrations.dispose());

  return {
    binding,
    integrations,
    standIn,
    kept,
    pages,
    command,
    add: async () => {
      const added = await integrations.add("mcp", { name: "Outlook", runs }, true, undefined, {
        clientId: standIn.clientId,
      });
      await browsed;
      return added.id;
    },
    setHome: async (next: McpPolicy) => {
      home = next;
      await binding.policyChanged();
    },
    setTask: (next: McpPolicy) => {
      forTask = next;
    },
    row: () => integrations.view().integrations[0],
    /** Every request that reached the stand-in Microsoft, sign-in and mail. */
    reached: () => standIn.graphRequests.length + standIn.tokenRequests.length,
  };
}

const elsewhereOnly: McpPolicy = {
  ...NO_MCP_POLICY,
  allowedMcpServers: [entries({ serverUrl: "https://mcp.example.com/*" })],
};
const refusedWords = m.integrationsMcpPolicyOnly({ servers: "https://mcp.example.com/*" });

describe("Outlook under the organization's MCP server policy", () => {
  it("is refused as it is added before the browser opens, and added once its command is allowed", async () => {
    const setup = await world();
    await setup.setHome(elsewhereOnly);
    await expect(setup.add()).rejects.toThrow(refusedWords);
    expect(setup.pages).toEqual([]);
    expect(setup.reached()).toBe(0);
    expect(setup.integrations.view().integrations).toEqual([]);

    await setup.setHome({
      ...NO_MCP_POLICY,
      allowedMcpServers: [entries({ serverCommand: setup.command })],
    });
    await setup.add();
    expect(setup.pages).toHaveLength(1);
    expect(setup.row()).toMatchObject({ name: "Outlook", health: "ok" });
  });

  it("shows a saved row blocked, reaches Microsoft for nothing, and works again once allowed", async () => {
    const setup = await world();
    const id = await setup.add();
    await setup.setHome(elsewhereOnly);
    const before = setup.reached();

    expect(setup.row()).toMatchObject({ blocked: true });
    await setup.integrations.check(id);
    await expect(setup.integrations.signInAgain(id)).rejects.toThrow(refusedWords);
    expect(
      await setup.binding.call(id, "list_mail", { folder: "inbox" }, { kind: "firstmate" }),
    ).toEqual({ text: serverBlockedWords("Outlook"), refused: "refused" });
    expect(setup.pages).toHaveLength(1);
    expect(setup.reached()).toBe(before);
    expect(setup.row()).toMatchObject({ blocked: true, health: "ok" });

    await setup.setHome(NO_MCP_POLICY);
    await setup.integrations.check(id);
    expect(setup.row()).not.toHaveProperty("blocked");
    expect(setup.reached()).toBeGreaterThan(before);
  });

  it("marks and refuses a denied draft tool, including an ask already waiting, while reads still run", async () => {
    const setup = await world();
    const id = await setup.add();
    const draft = { subject: "Re: plan", body: "Thanks." };
    const crew = setup.integrations.forTask(task.taskId);
    await crew.call("Outlook", "create_draft", draft, undefined, REASON);
    const ask = [...setup.kept.values()].at(-1);
    if (!ask) throw new Error("expected a draft ask");

    await setup.setHome({
      ...NO_MCP_POLICY,
      deniedMcpTools: entries({ serverCommand: setup.command, tools: ["create_draft"] }),
    });
    const before = setup.standIn.graphRequests.length;
    expect(setup.row()?.actions.find((action) => action.name === "create_draft")).toMatchObject({
      blocked: true,
    });
    expect((await setup.integrations.sendAsk(task.taskId, ask.id, "once")).ok).toBe(false);
    const again = await crew.call("Outlook", "create_draft", draft, undefined, REASON);
    expect(again).toMatchObject({
      refused: "refused",
      text: toolDeniedWords("Outlook", "create_draft"),
    });
    expect(
      await setup.binding.call(id, "create_draft", draft, { kind: "firstmate" }),
    ).toMatchObject({ refused: "refused" });
    expect(setup.standIn.graphRequests.length).toBe(before);

    await crew.call("Outlook", "list_mail", { folder: "inbox" }, undefined, REASON);
    const read = [...setup.kept.values()].at(-1);
    if (read && read.id !== ask.id) await setup.integrations.sendAsk(task.taskId, read.id, "once");
    expect(setup.standIn.graphRequests.length).toBeGreaterThan(before);
    expect(setup.standIn.graphRequests.slice(before).every((sent) => sent.method === "GET")).toBe(
      true,
    );
  });

  // INA-426: an Off can never be bypassed, so a denial written before an action was split holds
  // for every action that took part of its work.
  it("holds a denied tool's name for the actions split from it, on the row and in every call", async () => {
    const setup = await world();
    const id = await setup.add();
    await setup.setHome({
      ...NO_MCP_POLICY,
      deniedMcpTools: entries({ serverCommand: setup.command, tools: ["mark_read"] }),
    });
    const blocked = setup.row()?.actions.filter((action) => action.blocked);
    expect(blocked?.map((action) => action.name)).toEqual(["mark_read", "mark_unread"]);

    const before = setup.standIn.graphRequests.length;
    const message = { message_id: "AAMkInboxMsg001=" };
    const crew = setup.integrations.forTask(task.taskId);
    for (const [name, input] of [
      ["mark_unread", message],
      ["mark_read", { ...message, is_read: false }],
    ] as const)
      expect(await crew.call("Outlook", name, input, undefined, REASON)).toMatchObject({
        refused: "refused",
        text: toolDeniedWords("Outlook", "mark_unread"),
      });
    expect(await setup.binding.call(id, "mark_unread", message, task)).toMatchObject({
      refused: "refused",
    });
    expect(setup.standIn.graphRequests.length).toBe(before);
  });

  it("holds a task's call to the task's own policy", async () => {
    const setup = await world();
    const id = await setup.add();
    setup.setTask(elsewhereOnly);
    const before = setup.reached();

    expect(await setup.binding.call(id, "list_mail", { folder: "inbox" }, task)).toEqual({
      text: serverBlockedWords("Outlook"),
      refused: "refused",
    });
    expect(setup.reached()).toBe(before);
  });

  it("sends nothing for a call whose command stopped, with a policy that allows it", async () => {
    const setup = await world();
    const id = await setup.add();
    await setup.setHome({
      ...NO_MCP_POLICY,
      allowedMcpServers: [entries({ serverCommand: setup.command })],
    });
    const before = setup.reached();
    const stopped = new AbortController();
    stopped.abort();

    const answer = await setup.binding.call(
      id,
      "list_mail",
      { folder: "inbox" },
      task,
      undefined,
      stopped.signal,
    );
    expect(answer).toMatchObject({ refused: "refused" });
    expect(answer.text).toContain("was not sent");
    expect(setup.reached()).toBe(before);
  });

  it("sends nothing when its command stops while the call is still connecting", async () => {
    const setup = await world();
    const id = await setup.add();
    await setup.setHome({
      ...NO_MCP_POLICY,
      allowedMcpServers: [entries({ serverCommand: setup.command })],
    });
    const sent = setup.standIn.graphRequests.length;
    const stopped = new AbortController();

    // The stop lands while the call waits for its link: only the check after
    // connecting can hold the call back, not the check before it.
    const answer = setup.binding.call(
      id,
      "list_mail",
      { folder: "inbox" },
      task,
      undefined,
      stopped.signal,
    );
    stopped.abort();

    const outcome = await answer;
    expect(outcome).toMatchObject({ refused: "refused" });
    expect(outcome.text).toContain("was not sent");
    expect(setup.standIn.graphRequests.length).toBe(sent);
  });
});
