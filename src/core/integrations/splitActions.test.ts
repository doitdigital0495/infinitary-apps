import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationBinding, IntegrationConnection } from "./binding";
import { standInIntegration } from "./providers/standIn";
import { IntegrationsService } from "./service";
import { IntegrationSettingsStore } from "./store";

/**
 * Source: the approved plan of INA-426. "A provider can split a broad action: an
 * old name resolves to exactly one new action and follows that action's
 * rule, so an Off action is never bypassed. On update, Always allowed on a
 * broad read carries to the reads it covered, Off stays Off, new changes and
 * sends start at Asks you, deletes start Off."
 */
function notes() {
  const dir = scratchDir("fm-split-actions-");
  const folder = join(dir, "stand-in");
  const settings = join(dir, "integrations");
  mkdirSync(folder, { recursive: true });
  const kept = new Map<string, IntegrationAsk>();
  /** Start the app on the stand-in's broad actions, or on the build that split them. */
  const start = (offered: "broad" | "split") => {
    writeFileSync(join(folder, "notes.txt"), offered);
    return new IntegrationsService({
      bindings: [standInIntegration({ dir: folder })],
      store: new IntegrationSettingsStore(settings),
      asks: {
        keep: (_taskId, ask) => void kept.set(ask.id, ask),
        present: () => {},
        take: (_taskId, id) => {
          const ask = kept.get(id);
          return ask ? { ask } : { refused: "absent" };
        },
        record: () => {},
      },
    });
  };
  const ran = () => {
    try {
      return readFileSync(join(folder, "ran.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { action: string; input: unknown });
    } catch {
      return [];
    }
  };
  const call = (service: IntegrationsService, action: string, input: unknown) =>
    service.forTask("task-1").call("stand-in", action, input, undefined, "The captain asked.");
  return { start, ran, call, kept, settings };
}

const rules = (service: IntegrationsService, id = "stand-in") =>
  Object.fromEntries(
    service
      .view()
      .integrations.find((row) => row.id === id)
      ?.actions.map((action) => [action.name, action.rule]) ?? [],
  );

describe("a broad action split into smaller ones", () => {
  it("carries Always allowed on a read to its reads and Off to everything it covered", () => {
    const f = notes();
    const before = f.start("broad");
    before.setRule("stand-in", "read_notes", true);
    before.configure("stand-in", { actions: { change_notes: false } });

    expect(rules(f.start("split"))).toEqual({
      count_items: "ask",
      list_notes: "allow",
      read_note: "allow",
      search_notes: "allow",
      create_note: "never",
      rename_note: "never",
      move_note: "never",
      label_note: "never",
      delete_note: "never",
      share_note: "ask",
      comment_note: "ask",
    });
    // Nothing is moved: the older build, opened again, still finds its own action off.
    expect(rules(f.start("broad"))).toMatchObject({ change_notes: "never" });
  });

  it("starts changes and sends asking and deletes off, whatever the broad change was allowed", () => {
    const f = notes();
    f.start("broad").setRule("stand-in", "change_notes", true);
    expect(rules(f.start("split"))).toEqual({
      count_items: "ask",
      list_notes: "ask",
      read_note: "ask",
      search_notes: "ask",
      create_note: "ask",
      rename_note: "ask",
      move_note: "ask",
      label_note: "ask",
      delete_note: "never",
      share_note: "ask",
      comment_note: "ask",
    });
  });

  it("runs an old call as the one new action its input means, under that action's rule", async () => {
    const f = notes();
    f.start("broad").setRule("stand-in", "read_notes", true);
    const service = f.start("split");
    service.configure("stand-in", { actions: { search_notes: false } });

    await f.call(service, "read_notes", { note: "Packing" });
    await f.call(service, "read_notes", {});
    expect(f.ran()).toEqual([
      { action: "read_note", input: { note: "Packing" } },
      { action: "list_notes", input: {} },
    ]);
    expect(await f.call(service, "read_notes", { search: "passport" })).toMatchObject({
      refused: "refused",
      text: expect.stringContaining("search_notes is off"),
    });
    expect(await f.call(service, "change_notes", { do: "delete", note: "Packing" })).toMatchObject({
      refused: "refused",
      text: expect.stringContaining("delete_note is off"),
    });
    expect(f.ran()).toHaveLength(2);

    // A change that is on asks, and the card holds the small action, not the broad one.
    await f.call(service, "change_notes", { do: "rename", note: "Packing", to: "Luggage" });
    expect([...f.kept.values()].map(({ action, input }) => [action, JSON.parse(input)])).toEqual([
      ["rename_note", { note: "Packing", to: "Luggage" }],
    ]);

    // One that fits none of them says what to call instead, and runs nothing.
    expect(await f.call(service, "change_notes", { note: "Packing" })).toMatchObject({
      refused: "invalid",
      text: expect.stringContaining("create_note, rename_note, move_note, label_note, delete_note"),
    });
    expect(f.ran()).toHaveLength(2);
  });

  it("runs no card the captain read as the broad action", async () => {
    const f = notes();
    const before = f.start("broad");
    await f.call(before, "change_notes", { do: "create", note: "Packing" });
    const [ask] = f.kept.values();
    const sent = await f.start("split").sendAsk("task-1", ask?.id ?? "", "once");
    expect(sent.outcome).toMatchObject({
      kind: "refused",
      why: expect.stringContaining("The action changed since it was asked"),
    });
    expect(f.ran()).toEqual([]);
  });

  it("keeps one action the captain turns on, and the rest off, across a restart", () => {
    const f = notes();
    f.start("broad").configure("stand-in", { actions: { change_notes: false } });
    f.start("split").configure("stand-in", { actions: { create_note: true } });
    expect(rules(f.start("split"))).toMatchObject({
      create_note: "ask",
      rename_note: "never",
      move_note: "never",
      label_note: "never",
      delete_note: "never",
    });
  });
});

// The plan's "the first mate's integrations tool and panels read the same", for a manifest written
// before the split.
describe("a panel whose manifest names a broad action", () => {
  it("reaches the actions it covered and no other, each under its own rule", async () => {
    const f = notes();
    f.start("broad").setRule("stand-in", "read_notes", true);
    const service = f.start("split");
    service.configure("stand-in", { actions: { search_notes: false } });
    const panel = service.forPanel({
      key: "workspace:notes",
      title: "Notes",
      uses: [{ integration: "stand-in", actions: ["read_notes"], why: "Shows your notes." }],
    });

    expect(panel.list()[0]?.groups).toEqual([
      { group: "read_notes", actions: 3, allow: 2, ask: 0, never: 1 },
    ]);
    const shown = panel.show("stand-in") as { actions: { name: string }[] };
    expect(shown.actions.map((action) => action.name)).toEqual([
      "list_notes",
      "read_note",
      "search_notes",
    ]);
    expect(panel.show("stand-in", "read_note")).toMatchObject({
      action: { name: "read_note", input: { required: ["note"] } },
    });
    expect(panel.show("stand-in", "rename_note")).toMatchObject({ refused: "refused" });

    await panel.call("stand-in", "read_notes", { note: "Packing" });
    await panel.call("stand-in", "list_notes", {});
    expect(await panel.call("stand-in", "read_notes", { search: "passport" })).toMatchObject({
      refused: "refused",
      text: expect.stringContaining("search_notes is off"),
    });
    for (const name of ["change_notes", "rename_note"])
      expect(
        await panel.call("stand-in", name, { do: "rename", note: "Packing", to: "Luggage" }),
      ).toMatchObject({ refused: "refused" });
    expect(f.ran()).toEqual([
      { action: "read_note", input: { note: "Packing" } },
      { action: "list_notes", input: {} },
    ]);
  });
});

/** A new action may take the broad one's own name, as a planner's `create_task` does. */
describe("a new action that takes the broad action's name", () => {
  const BROAD = "Create a task, or a subtask under `parent`.";
  function planner() {
    const root = join(scratchDir("fm-split-shared-"), "integrations");
    const ran: string[] = [];
    const strict = z.strictObject({ title: z.string() });
    const broad: Partial<IntegrationConnection> & Pick<IntegrationConnection, "actions"> = {
      actions: [
        {
          name: "create_task",
          label: "Create a task",
          effect: "changes",
          description: BROAD,
          input: z.strictObject({ title: z.string(), parent: z.string().optional() }),
        },
      ],
    };
    const split: typeof broad = {
      actions: [
        {
          name: "create_task",
          label: "Create a task",
          effect: "changes",
          description: "Create a task.",
          input: strict,
        },
        {
          name: "create_subtask",
          label: "Create a subtask",
          effect: "changes",
          description: "Create a subtask under a task.",
          input: strict.extend({ parent: z.string() }),
        },
      ],
      splits: [
        {
          name: "create_task",
          was: { descriptions: [BROAD], effect: "changes" },
          covers: ["create_task", "create_subtask"],
          resolve: (input) =>
            (input as { parent?: string }).parent === undefined
              ? { action: "create_task", input }
              : { action: "create_subtask", input },
        },
      ],
    };
    const start = (offers: typeof broad) => {
      const binding: IntegrationBinding = {
        kind: "stand-in",
        connections: () => [
          { id: "planner", name: "Planner", account: "sam", health: "ok", ...offers },
        ],
        check: async () => {},
        remove: () => {},
        call: async (_id, action) => {
          ran.push(action);
          return { text: `Ran ${action}.` };
        },
      };
      return new IntegrationsService({
        bindings: [binding],
        store: new IntegrationSettingsStore(root),
      });
    };
    return { broad: () => start(broad), split: () => start(split), ran };
  }

  it("holds an old Off on both until the captain turns one on, which stays on alone", () => {
    const f = planner();
    f.broad().configure("planner", { actions: { create_task: false } });
    expect(rules(f.split(), "planner")).toEqual({ create_task: "never", create_subtask: "never" });
    f.split().configure("planner", { actions: { create_task: true } });
    expect(rules(f.split(), "planner")).toEqual({ create_task: "ask", create_subtask: "never" });
  });

  it("never reaches the subtask, which is off, through the name they shared", async () => {
    const f = planner();
    const service = f.split();
    service.configure("planner", { actions: { create_subtask: false } });
    service.setRule("planner", "create_task", true);
    const call = (input: unknown) =>
      service.forTask("task-1").call("Planner", "create_task", input, undefined, "Asked.");
    expect(await call({ title: "Book a hotel", parent: "Trip" })).toMatchObject({
      refused: "refused",
      text: expect.stringContaining("create_subtask is off"),
    });
    expect(f.ran).toEqual([]);
    await call({ title: "Book a hotel" });
    expect(f.ran).toEqual(["create_task"]);
  });

  it("asks again for the new action when the broad one of that name was always allowed", () => {
    const f = planner();
    f.broad().setRule("planner", "create_task", true);
    expect(rules(f.split(), "planner")).toEqual({ create_task: "ask", create_subtask: "ask" });
  });
});

describe("one rule for a group's actions", () => {
  const group = ["create_note", "rename_note", "move_note", "label_note"];

  it("sets every action named, leaves the delete off, and turns the whole group off", () => {
    const f = notes();
    const service = f.start("split");
    service.setRules("stand-in", { rule: "allow", actions: group });
    const allowed = Object.fromEntries(group.map((name) => [name, "allow"]));
    expect(rules(f.start("split"))).toMatchObject({
      ...allowed,
      delete_note: "never",
      share_note: "ask",
      comment_note: "ask",
    });

    service.setRules("stand-in", { rule: "never", actions: [...group, "delete_note"] });
    const off = Object.fromEntries(group.map((name) => [name, "never"]));
    expect(rules(f.start("split"))).toMatchObject({ ...off, delete_note: "never" });

    // Back at Asks you, no Always allowed from before the Off comes back.
    service.setRules("stand-in", { rule: "ask", actions: group });
    const asks = Object.fromEntries(group.map((name) => [name, "ask"]));
    expect(rules(f.start("split"))).toMatchObject({ ...asks, delete_note: "never" });
  });

  it("changes none of them when one is refused", () => {
    const f = notes();
    const service = f.start("split");
    expect(() =>
      service.setRules("stand-in", { rule: "allow", actions: [...group, "burn_note"] }),
    ).toThrow(/no action burn_note/);
    const asks = Object.fromEntries(group.map((name) => [name, "ask"]));
    expect(rules(f.start("split"))).toMatchObject(asks);
  });
});
