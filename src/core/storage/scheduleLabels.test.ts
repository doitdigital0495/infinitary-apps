/**
 * Where a rule's labels are saved (the automation-labels part of the
 * captain's approved plan; docs/saved-data-compatibility.md, "A rule's
 * labels"): the settings row `automation-labels`, never a migration of its
 * own. A rule saved before labels reads back with none, one saved after keeps
 * its labels across a reopen, and a rule that leaves takes them with it.
 */
import { HEARTBEAT_RULE_ID } from "@shared/heartbeat";
import { expect, it } from "vitest";
import { tmpUserData } from "../../../tests/helpers/migrations";
import { openDatabase } from "./db";
import { type ScheduleRecord, ScheduleStore } from "./scheduleStore";
import { SettingsStore } from "./settingsStore";

const rule = (id: string, extra: Partial<ScheduleRecord> = {}): ScheduleRecord => ({
  id,
  spec: { kind: "every", minutes: 60 },
  prompt: "Check the inbox and file what came in.",
  nextFire: 1_796_000_000_000,
  createdAt: 1_795_000_000_000,
  captainRequested: true,
  name: "ClickUp daily triage",
  state: "enabled",
  revision: 3,
  ...extra,
});

it("reads a rule saved before labels with none, and keeps labels saved after across a reopen", () => {
  const dir = tmpUserData();
  const db = openDatabase(dir);
  const store = new ScheduleStore(db);
  store.insert(rule("before"));
  // A rule with none writes no row, so it reads as a profile from before labels does.
  expect(new SettingsStore(db).automationLabels().size).toBe(0);
  expect(store.get("before")).toEqual(rule("before"));
  store.insert(rule("after", { createdAt: 1_795_000_060_000, labels: ["Miko", "Personal"] }));
  db.close();

  const reopened = openDatabase(dir);
  const again = new ScheduleStore(reopened);
  expect(again.get("after")?.labels).toEqual(["Miko", "Personal"]);
  expect(again.list().map(({ id, labels }) => ({ id, labels }))).toEqual([
    { id: "before", labels: undefined },
    { id: "after", labels: ["Miko", "Personal"] },
  ]);
  reopened.close();
});

it("drops a rule's labels when it leaves, so the Heartbeat rule returns without them", () => {
  const db = openDatabase(tmpUserData());
  const store = new ScheduleStore(db);
  const heartbeat = rule(HEARTBEAT_RULE_ID, { name: "Heartbeat" });
  store.insert({ ...heartbeat, labels: ["Fleet"] });
  store.insert(rule("gone", { labels: ["Miko"] }));

  // The Heartbeat rule leaves with its runbook's switch and keeps its runs (docs/automation.md).
  store.removeKeepingRuns(HEARTBEAT_RULE_ID);
  store.insert(heartbeat);
  expect(store.get(HEARTBEAT_RULE_ID)?.labels).toBeUndefined();

  store.delete("gone");
  expect([...new SettingsStore(db).automationLabels().keys()]).toEqual([]);
  db.close();
});

it("treats a saved value that is not a list of names as none, keeps it as written, and keeps the other rules' labels", () => {
  const db = openDatabase(tmpUserData());
  const store = new ScheduleStore(db);
  store.insert(rule("odd", { labels: ["Personal"] }));
  store.insert(rule("kept", { labels: ["Miko"] }));
  db.prepare("UPDATE settings SET value = ? WHERE key = 'automation-labels'").run(
    '{"odd":{"Miko":1},"kept":["Miko"]}',
  );
  expect(store.get("odd")?.labels).toBeUndefined();
  expect(store.get("kept")?.labels).toEqual(["Miko"]);

  // An entry in another shape, such as a newer build's, outlives another rule's save.
  store.saveLabels("kept", ["Miko", "Fleet"]);
  const saved = db.prepare("SELECT value FROM settings WHERE key = 'automation-labels'").get() as {
    value: string;
  };
  expect(JSON.parse(saved.value)).toEqual({ odd: { Miko: 1 }, kept: ["Miko", "Fleet"] });
  db.close();
});
