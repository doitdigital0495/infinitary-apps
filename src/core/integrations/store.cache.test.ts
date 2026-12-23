import fs, { chmodSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IntegrationPlaceGrant } from "@shared/writeAsk";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { IntegrationSettingsStore, IntegrationsService } from ".";
import type { IntegrationActionSpec, IntegrationBinding } from "./binding";
import { actionSignature } from "./yeses";

/**
 * INA-574 Part 3 (cache-integration-approvals):
 * - In-process revocations and external on-disk edits/deletions/corruption of
 *   integration grant files invalidate immediately and never approve a revoked
 *   action, preserving exact unreadable-file fallbacks.
 * - viewOf/roster/show across hundreds of actions read each grant file at most
 *   once per row instead of re-reading per action.
 */

function makeAction(name: string, effect: "reads" | "changes" = "reads"): IntegrationActionSpec {
  return {
    name,
    label: `Action ${name}`,
    description: `Runs ${name}`,
    effect,
    input: z.object({}),
  };
}

function makeBinding(
  actions: IntegrationActionSpec[],
  options: { asksItself?: { name: string; effects: ("reads" | "changes")[] } } = {},
) {
  const ran: string[] = [];
  const binding: IntegrationBinding = {
    kind: "google",
    ...(options.asksItself ? { asksItself: options.asksItself } : {}),
    connections: () => [
      {
        id: "google",
        name: "Google",
        account: "alex@example.com",
        health: "ok",
        actions,
      },
    ],
    check: async () => {},
    remove: () => {},
    call: async (_id, action) => {
      ran.push(action);
      return { text: `ran ${action}` };
    },
  };
  return { binding, ran };
}

describe("IntegrationSettingsStore grant cache invalidation (INA-574)", () => {
  it("invalidates immediately on in-process Always allow revocation and never approves a revoked action", async () => {
    const dir = scratchDir("infinitary-approvals-revoke-");
    const store = new IntegrationSettingsStore(dir);
    const listMail = makeAction("list_mail", "reads");
    const sendMail = makeAction("send_mail", "changes");
    const { binding, ran } = makeBinding([listMail, sendMail]);
    const service = new IntegrationsService({ bindings: [binding], store });

    // Grant Always allow, warm the cache via view() and call(), and confirm it runs.
    service.setRule("google", "list_mail", true);
    expect(service.view().integrations[0]?.actions[0]?.rule).toBe("allow");
    const first = await service.call({ kind: "firstmate" }, "Google", "list_mail", {});
    expect(first.refused).toBeUndefined();
    expect(ran).toEqual(["list_mail"]);

    // Revoke via setRule: next call, view, and actionRule must immediately stop approving it.
    service.setRule("google", "list_mail", false);
    const ref = store.connections().google?.ref;
    expect(service.view().integrations[0]?.actions[0]?.rule).toBe("ask");
    expect(service.actionRule("google", ref, "list_mail")).toBe("ask");
    const afterRevoke = await service.call({ kind: "firstmate" }, "Google", "list_mail", {});
    expect(afterRevoke.refused).toBe("refused");
    expect(ran).toEqual(["list_mail"]);

    // Grant via setRules and revoke via configure switch flip: must also invalidate immediately.
    service.setRules("google", { rule: "allow", actions: ["list_mail"] });
    expect(service.actionRule("google", ref, "list_mail")).toBe("allow");
    service.configure("google", { actions: { list_mail: false } });
    expect(service.actionRule("google", ref, "list_mail")).toBe("never");
    service.configure("google", { actions: { list_mail: true } });
    expect(service.actionRule("google", ref, "list_mail")).toBe("ask");
    const afterReenable = await service.call({ kind: "firstmate" }, "Google", "list_mail", {});
    expect(afterReenable.refused).toBe("refused");
    expect(ran).toEqual(["list_mail"]);
  });

  it("invalidates immediately on external disk edits, deletions, and corruption of action-approvals.json", async () => {
    const dir = scratchDir("infinitary-approvals-external-");
    const store = new IntegrationSettingsStore(dir);
    const listMail = makeAction("list_mail", "reads");
    const { binding, ran } = makeBinding([listMail]);
    const service = new IntegrationsService({ bindings: [binding], store });

    service.setRule("google", "list_mail", true);
    const ref = store.connections().google?.ref ?? "";
    expect(store.approvals()[ref]?.list_mail).toBe(actionSignature(listMail));
    expect((await service.call({ kind: "firstmate" }, "Google", "list_mail", {})).refused).toBe(
      undefined,
    );
    expect(ran).toEqual(["list_mail"]);

    // External edit removes the grant from action-approvals.json without calling store.writeApprovals.
    const file = join(dir, "action-approvals.json");
    writeFileSync(file, "{}\n", { mode: 0o600 });
    expect(store.approvals()).toEqual({});
    const afterEdit = await service.call({ kind: "firstmate" }, "Google", "list_mail", {});
    expect(afterEdit.refused).toBe("refused");
    expect(ran).toEqual(["list_mail"]);

    // Restore grant externally, warm cache, then corrupt JSON -> unreadable fallback returns {}.
    writeFileSync(file, `${JSON.stringify({ [ref]: { list_mail: actionSignature(listMail) } })}\n`);
    expect(store.approvals()[ref]?.list_mail).toBe(actionSignature(listMail));
    writeFileSync(file, "{not-valid-json");
    expect(store.approvals()).toEqual({});
    const afterCorrupt = await service.call({ kind: "firstmate" }, "Google", "list_mail", {});
    expect(afterCorrupt.refused).toBe("refused");
    expect(ran).toEqual(["list_mail"]);

    // Restore grant externally, warm cache, then unlink file -> ENOENT fallback returns {}.
    writeFileSync(file, `${JSON.stringify({ [ref]: { list_mail: actionSignature(listMail) } })}\n`);
    expect(store.approvals()[ref]?.list_mail).toBe(actionSignature(listMail));
    unlinkSync(file);
    expect(store.approvals()).toEqual({});
    const afterDelete = await service.call({ kind: "firstmate" }, "Google", "list_mail", {});
    expect(afterDelete.refused).toBe("refused");
    expect(ran).toEqual(["list_mail"]);
  });

  it("preserves unreadable-file fallback behavior for chosenAsks, places, placeKeeps, and ruleMarks", () => {
    const dir = scratchDir("infinitary-approvals-fallbacks-");
    const store = new IntegrationSettingsStore(dir);

    // Missing chosen-asks.json returns {} (no user-chosen asks).
    expect(store.chosenAsks()).toEqual({});

    // Valid chosen-asks.json caches and serves parsed value.
    store.writeChosenAsks({ "c-1": ["list_mail"] });
    expect(store.chosenAsks()).toEqual({ "c-1": ["list_mail"] });

    // Corrupt chosen-asks.json returns undefined so asksItself actions fail closed to asking.
    const chosenFile = join(dir, "chosen-asks.json");
    writeFileSync(chosenFile, "{corrupt");
    expect(store.chosenAsks()).toBeUndefined();

    // Deleting chosen-asks.json restores missing-file fallback {}.
    unlinkSync(chosenFile);
    expect(store.chosenAsks()).toEqual({});

    // places, placeKeeps, and ruleMarks also invalidate on external edit/corruption and return {}.
    const grant: IntegrationPlaceGrant = {
      scope: "repo:acme/app",
      words: "acme/app",
      signature: "sig",
      mark: "m1",
      at: 1000,
      card: "card-1",
    };
    store.writePlaces({ "c-1": { push: [grant] } });
    expect(store.places()["c-1"]?.push).toHaveLength(1);
    writeFileSync(join(dir, "place-approvals.json"), "not-json");
    expect(store.places()).toEqual({});

    store.writePlaceKeeps({
      "c-1": [
        {
          action: "send_mail",
          tool: "send_mail",
          choice: "always",
          label: "Always",
          asker: "Gmail",
          at: 1000,
        },
      ],
    });
    expect(store.placeKeeps()["c-1"]).toHaveLength(1);
    writeFileSync(join(dir, "place-keeps.json"), "not-json");
    expect(store.placeKeeps()).toEqual({});

    store.writeRuleMarks({ "c-1": { send_mail: "mark-1" } });
    expect(store.ruleMarks()["c-1"]?.send_mail).toBe("mark-1");
    writeFileSync(join(dir, "rule-marks.json"), "not-json");
    expect(store.ruleMarks()).toEqual({});

    // Permission-denied (chmod 000) invalidates cached chosenAsks via ctimeMs and returns undefined.
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      store.writeChosenAsks({ "c-1": ["list_mail"] });
      expect(store.chosenAsks()).toEqual({ "c-1": ["list_mail"] });
      chmodSync(chosenFile, 0o000);
      try {
        expect(store.chosenAsks()).toBeUndefined();
      } finally {
        chmodSync(chosenFile, 0o600);
      }
    }
  });

  it("isolates the cache from caller mutations of returned objects", () => {
    const dir = scratchDir("infinitary-approvals-clone-");
    const store = new IntegrationSettingsStore(dir);
    store.writeApprovals({ "c-1": { list_mail: "sig-1" } });
    store.writeChosenAsks({ "c-1": ["send_mail"] });

    const approvals = store.approvals();
    if (approvals["c-1"]) approvals["c-1"].list_mail = "tampered";
    approvals["c-2"] = { other: "sig-2" };

    const chosen = store.chosenAsks();
    chosen?.["c-1"]?.push("tampered");

    expect(store.approvals()).toEqual({ "c-1": { list_mail: "sig-1" } });
    expect(store.chosenAsks()).toEqual({ "c-1": ["send_mail"] });
  });

  it("reads each grant file at most once across 450 actions in viewOf, roster, and show", () => {
    const dir = scratchDir("infinitary-approvals-single-read-");
    const store = new IntegrationSettingsStore(dir);
    const actions = Array.from({ length: 450 }, (_, index) =>
      makeAction(`action_${index}`, index % 2 === 0 ? "reads" : "changes"),
    );
    const { binding } = makeBinding(actions, {
      asksItself: { name: "Google", effects: ["reads"] },
    });
    const service = new IntegrationsService({ bindings: [binding], store });

    // Initialize connection ref and populate realistic grant files (211 approvals + keeps + asks).
    service.view();
    const ref = store.connections().google?.ref ?? "";
    const approvalEntries: Record<string, string> = {};
    for (const spec of actions.slice(0, 211)) {
      approvalEntries[spec.name] = actionSignature(spec);
    }
    store.writeApprovals({ [ref]: approvalEntries });
    store.writeChosenAsks({ [ref]: ["action_0", "action_2"] });
    store.writePlaceKeeps({
      [ref]: [
        {
          action: "action_1",
          tool: "action_1",
          choice: "always",
          label: "Always",
          asker: "Google",
          at: 1000,
        },
      ],
    });

    const openSpy = vi.spyOn(fs, "openSync");
    const approvalsSpy = vi.spyOn(store, "approvals");
    const chosenAsksSpy = vi.spyOn(store, "chosenAsks");
    const placeKeepsSpy = vi.spyOn(store, "placeKeeps");
    const opensOf = (filename: string) =>
      openSpy.mock.calls.filter(([path]) => String(path).endsWith(filename)).length;

    try {
      const view = service.view();
      expect(view.integrations[0]?.actions).toHaveLength(450);
      // Cold pass: each grant file is opened from disk at most once across all 450 actions.
      expect(opensOf("action-approvals.json")).toBe(1);
      expect(opensOf("chosen-asks.json")).toBe(1);
      expect(opensOf("place-keeps.json")).toBe(1);
      // rows() reads once for reconciliation/pruning and viewOf() reads once for all 450 actions.
      expect(approvalsSpy.mock.calls.length).toBeLessThanOrEqual(2);
      expect(chosenAsksSpy.mock.calls.length).toBeLessThanOrEqual(2);
      expect(placeKeepsSpy.mock.calls.length).toBeLessThanOrEqual(2);

      // Verify action rules computed from the single-read snapshot.
      const viewActions = view.integrations[0]?.actions ?? [];
      expect(viewActions[0]?.rule).toBe("allow"); // granted in approvals
      expect(viewActions[1]?.placeKept?.asker).toBe("Google");
      expect(viewActions[212]?.rule).toBe("allow"); // reads + asksItself, not in chosenAsks
      expect(viewActions[213]?.rule).toBe("ask"); // changes, not granted

      openSpy.mockClear();
      approvalsSpy.mockClear();
      chosenAsksSpy.mockClear();
      placeKeepsSpy.mockClear();

      // Warm pass through roster(): 0 disk opens (proves cache hits) and O(1) store reads.
      const roster = service.roster();
      const googleEntry = roster.find((entry) => entry.id === "google");
      expect(googleEntry).toBeDefined();
      expect(opensOf("action-approvals.json")).toBe(0);
      expect(opensOf("chosen-asks.json")).toBe(0);
      expect(opensOf("place-keeps.json")).toBe(0);
      expect(approvalsSpy.mock.calls.length).toBeLessThanOrEqual(3);
      expect(chosenAsksSpy.mock.calls.length).toBeLessThanOrEqual(3);
      expect(placeKeepsSpy.mock.calls.length).toBeLessThanOrEqual(2);

      openSpy.mockClear();
      approvalsSpy.mockClear();
      chosenAsksSpy.mockClear();
      placeKeepsSpy.mockClear();

      // Warm pass through show(): 0 disk opens (proves cache hits) and O(1) store reads.
      const shown = service.show("Google");
      expect("actions" in shown && Array.isArray(shown.actions)).toBe(true);
      expect(opensOf("action-approvals.json")).toBe(0);
      expect(opensOf("chosen-asks.json")).toBe(0);
      expect(opensOf("place-keeps.json")).toBe(0);
      expect(approvalsSpy.mock.calls.length).toBeLessThanOrEqual(3);
      expect(chosenAsksSpy.mock.calls.length).toBeLessThanOrEqual(3);
      expect(placeKeepsSpy.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      openSpy.mockRestore();
      approvalsSpy.mockRestore();
      chosenAsksSpy.mockRestore();
      placeKeepsSpy.mockRestore();
    }
  });
});
