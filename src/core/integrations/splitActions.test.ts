import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationActionSpec, IntegrationSplit } from "./binding";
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

const rules = (service: IntegrationsService) =>
  Object.fromEntries(
    service
      .view()
      .integrations.find((row) => row.id === "stand-in")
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

// The plan's "Off stays Off": one name for both would leave an old Off with two meanings, unless
// the split says so and a list saved since says which one it holds.
describe("a new action that keeps the broad action's name", () => {
  const task = (name: string, description: string): IntegrationActionSpec => ({
    name,
    label: name,
    effect: "changes",
    description,
    input: z.looseObject({}),
  });
  const planner = (root: string, actions: IntegrationActionSpec[], splits?: IntegrationSplit[]) =>
    new IntegrationsService({
      bindings: [
        {
          kind: "stand-in",
          connections: () => [
            { id: "planner", account: "sam", health: "ok", actions, ...(splits ? { splits } : {}) },
          ],
          check: async () => {},
          remove: () => {},
          call: async () => ({ text: "Ran." }),
        },
      ],
      store: new IntegrationSettingsStore(root),
    });
  const split = (more: Partial<IntegrationSplit> = {}): IntegrationSplit => ({
    name: "create_task",
    was: { descriptions: ["Create a task or a subtask."], effect: "changes" },
    covers: ["create_subtask"],
    resolve: (input) => ({ action: "create_task", input }),
    ...more,
  });
  const NARROW = [
    task("create_task", "Create a task."),
    task("create_subtask", "Create a subtask."),
  ];
  const ruled = (service: IntegrationsService) =>
    Object.fromEntries(
      service.view().integrations[0]?.actions.map((action) => [action.name, action.rule]) ?? [],
    );
  const folder = () => join(scratchDir("fm-split-shared-"), "integrations");

  it("is refused before any saved choice is read, unless the split says it keeps the name", () => {
    expect(() => planner(folder(), NARROW, [split()]).view()).toThrow(/create_task was split/);
    expect(() =>
      planner(
        folder(),
        [task("create_subtask", "Create a subtask.")],
        [split({ keeps: true })],
      ).view(),
    ).toThrow(/create_task says it keeps its name/);
    expect(() =>
      planner(
        folder(),
        [...NARROW, task("create_task_alone", "Create a task alone.")],
        [split({ keeps: true })],
      ).view(),
    ).toThrow(/create_task_alone marks a saved list/);
  });

  it("holds an old Off for both, and one chosen since for the narrower action alone", () => {
    const root = folder();
    const broad = () => planner(root, [task("create_task", "Create a task or a subtask.")]);
    const now = () => planner(root, NARROW, [split({ keeps: true })]);
    broad().configure("planner", { actions: { create_task: false } });
    expect(ruled(now())).toEqual({ create_task: "never", create_subtask: "never" });

    now().configure("planner", { actions: { create_subtask: true } });
    expect(ruled(now())).toEqual({ create_task: "never", create_subtask: "ask" });
    // The older build, opened again, still finds its own action off.
    expect(ruled(broad())).toEqual({ create_task: "never" });

    now().configure("planner", { actions: { create_task: true } });
    now().configure("planner", { actions: { create_task: false } });
    expect(ruled(now())).toEqual({ create_task: "never", create_subtask: "ask" });
  });

  // An Off the older build wrote after the split was first opened is a broad one again.
  it("holds an Off an older build saves again for both", () => {
    const root = folder();
    const broad = () => planner(root, [task("create_task", "Create a task or a subtask.")]);
    const now = () => planner(root, NARROW, [split({ keeps: true })]);
    now().configure("planner", { actions: { create_task: false } });
    now().configure("planner", { actions: { create_task: true } });
    broad().configure("planner", { actions: { create_task: false } });
    expect(ruled(now())).toEqual({ create_task: "never", create_subtask: "never" });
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
