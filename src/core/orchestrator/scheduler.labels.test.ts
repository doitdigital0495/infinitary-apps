/**
 * A rule's labels at the Scheduler, their one writer (the automation-labels
 * part of the captain's approved plan; docs/automation.md, "Labels"): a
 * label change is no edit, so it never raises the revision or takes back a
 * waiting run, and it works on a rule from a file and on the Heartbeat rule.
 */
import type { FmEvent } from "@shared/events";
import { HEARTBEAT_RULE_ID } from "@shared/heartbeat";
import { expect, it } from "vitest";
import { openInMemoryDatabase } from "../storage/db";
import { ScheduleStore } from "../storage/scheduleStore";
import { Scheduler } from "./scheduler";

function setup(now = () => Date.UTC(2026, 11, 19, 12)) {
  const store = new ScheduleStore(openInMemoryDatabase());
  const lines: string[] = [];
  const events: FmEvent[] = [];
  const scheduler = new Scheduler({
    store,
    notify: () => {},
    broadcastEvent: (event) => events.push(event),
    now,
  });
  const say = (text: string) => lines.push(text);
  return { store, scheduler, lines, events, say };
}

const daily = { kind: "daily", hour: 9, minute: 0, timeZone: "UTC" } as const;

it("saves a rule's labels trimmed, once per name whatever its case, alphabetical, and keeps them across a restart", () => {
  const { store, scheduler } = setup();
  const rule = scheduler.create(
    daily,
    "Triage the ClickUp inbox.",
    true,
    "ClickUp daily triage",
    undefined,
    {
      labels: [" Personal ", "miko", "Miko", "CI"],
    },
  );
  expect(rule.labels).toEqual(["CI", "miko", "Personal"]);
  const restarted = new Scheduler({ store, notify: () => {}, broadcastEvent: () => {} });
  expect(restarted.rule(rule.id).labels).toEqual(["CI", "miko", "Personal"]);
});

it("replaces a rule's labels without a new revision, and leaves a run waiting for the first mate", () => {
  let clock = Date.UTC(2026, 11, 19, 8);
  const { store, scheduler, lines, say } = setup(() => clock);
  const rule = scheduler.create(
    daily,
    "Daily bookkeeping and snapshot.",
    true,
    "Daily bookkeeping",
  );
  clock = Date.UTC(2026, 11, 19, 9, 1);
  scheduler.tick(clock);
  expect(store.waiting(rule.id)).toHaveLength(1);

  const labelled = scheduler.setLabels(rule.id, ["Finance"], { say });

  expect(labelled.revision).toBe(rule.revision);
  expect(store.get(rule.id)?.labels).toEqual(["Finance"]);
  expect(store.waiting(rule.id)).toHaveLength(1);
  expect(lines).toEqual(["Automation labelled Finance - Daily bookkeeping"]);
});

it("says nothing when the labels do not change, and clears them with an empty list", () => {
  const { store, scheduler, lines, say } = setup();
  const rule = scheduler.create(daily, "Daily board.", true, "Daily board");
  scheduler.setLabels(rule.id, ["Geris"], { say });
  scheduler.setLabels(rule.id, [" Geris "], { say });
  expect(lines).toHaveLength(1);
  scheduler.setLabels(rule.id, [], { say });
  expect(store.get(rule.id)?.labels).toBeUndefined();
  expect(lines[1]).toBe("Automation labels cleared - Daily board");
});

it("keeps a rule's labels through an edit of its name, schedule and prompt", () => {
  const { store, scheduler } = setup();
  const rule = scheduler.create(daily, "Quarterly VAT pre-check.", true, "VAT", undefined, {
    labels: ["Finance"],
  });
  const edited = scheduler.update(rule.id, {
    name: "Quarterly VAT pre-check",
    prompt: "Pre-check the VAT.",
  });
  expect(edited.revision).toBe(rule.revision + 1);
  expect(store.get(rule.id)?.labels).toEqual(["Finance"]);
  scheduler.pause(rule.id);
  scheduler.resume(rule.id);
  expect(store.get(rule.id)?.labels).toEqual(["Finance"]);
});

it("refuses a ninth label, one past 32 characters and an empty one, and saves none of them", () => {
  const { store, scheduler } = setup();
  const rule = scheduler.create(daily, "Backup check.", true, "Backup");
  const nine = Array.from({ length: 9 }, (_, index) => `label ${index}`);
  expect(() => scheduler.setLabels(rule.id, nine)).toThrow("at most 8 labels");
  expect(() => scheduler.setLabels(rule.id, ["x".repeat(33)])).toThrow("1 to 32 characters");
  expect(() => scheduler.setLabels(rule.id, ["  "])).toThrow("1 to 32 characters");
  expect(store.get(rule.id)?.labels).toBeUndefined();
});

it("labels a rule from a project file and the Heartbeat rule, whose other fields stay fixed", () => {
  const { store, scheduler } = setup();
  store.insert({
    id: "from-file",
    spec: { kind: "every", minutes: 60 },
    prompt: "Reply to each outside reporter.",
    nextFire: 1_796_000_000_000,
    createdAt: 1_795_000_000_000,
    state: "draft",
    revision: 1,
    name: "Outside intake",
    source: { repoId: "repo-harbour", key: "outside-intake", commit: "a".repeat(40) },
  });
  scheduler.setLabels("from-file", ["Miko"]);
  expect(store.get("from-file")?.labels).toEqual(["Miko"]);

  scheduler.keepBrought(true);
  scheduler.setLabels(HEARTBEAT_RULE_ID, ["Fleet"]);
  expect(store.get(HEARTBEAT_RULE_ID)?.labels).toEqual(["Fleet"]);
  expect(() => scheduler.update(HEARTBEAT_RULE_ID, { name: "Beat" })).toThrow();
});
