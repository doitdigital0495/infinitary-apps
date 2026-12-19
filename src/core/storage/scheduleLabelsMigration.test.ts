/**
 * The saved-data step for a rule's labels (the automation-labels part of the
 * captain's approved plan; docs/saved-data-compatibility.md, "A rule's
 * labels"): a rule saved before it reads back with none, and one saved after
 * keeps its labels across a reopen.
 */
import { expect, it } from "vitest";
import { tmpUserData } from "../../../tests/helpers/migrations";
import { openDatabase } from "./db";
import { MIGRATIONS } from "./migrations";
import { type ScheduleRecord, ScheduleStore } from "./scheduleStore";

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
  const older = openDatabase(dir, MIGRATIONS.length - 1);
  // The store writes the labels column, which this older database lacks.
  const saved = rule("before");
  older
    .prepare(
      `INSERT INTO schedules (id, spec_kind, interval_minutes, prompt, next_fire, created_at, captain_requested, name, state, revision)
       VALUES (?, 'every', 60, ?, ?, ?, 1, ?, ?, ?)`,
    )
    .run(
      saved.id,
      saved.prompt,
      saved.nextFire,
      saved.createdAt,
      saved.name,
      saved.state,
      saved.revision,
    );
  older.close();

  const db = openDatabase(dir);
  const store = new ScheduleStore(db);
  expect(store.get("before")).toEqual(rule("before"));
  store.insert(rule("after", { labels: ["Miko", "Personal"] }));
  db.close();

  const reopened = openDatabase(dir);
  expect(new ScheduleStore(reopened).get("after")?.labels).toEqual(["Miko", "Personal"]);
  reopened.close();
});

it("treats a saved value that is not a list of names as none", () => {
  const dir = tmpUserData();
  const db = openDatabase(dir);
  const store = new ScheduleStore(db);
  store.insert(rule("odd"));
  db.prepare("UPDATE schedules SET labels = ? WHERE id = ?").run('{"Miko":1}', "odd");
  expect(store.get("odd")?.labels).toBeUndefined();
  db.close();
});
