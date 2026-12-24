import { describe, expect, it, vi } from "vitest";
import { tableRowsRead } from "../../../tests/helpers/tableRowsRead";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { openInMemoryDatabase } from "./db";
import { TaskEventStore } from "./taskEventStore";

// INA-574 part narrow-timeline-reads: callers needing one or two event kinds
// must seek task_events_task_kind_at instead of loading and decoding a task's
// entire multi-megabyte timeline.
describe("TaskEventStore narrow kind-filtered readers", () => {
  it("reads only requested kinds in chronological order using task_events_task_kind_at", () => {
    const db = openInMemoryDatabase();
    let now = 1_000;
    const tasks = new TaskService({ db, now: () => (now += 1) });
    try {
      seedTask(tasks, { id: "t1", title: "Trim timeline reads", status: "running" });
      const events = new TaskEventStore(db);
      events.insert({
        taskId: "t1",
        at: 2_000,
        actor: "host",
        kind: "briefed",
        text: "first brief",
      });
      for (let i = 0; i < 120; i += 1) {
        events.insert({
          taskId: "t1",
          at: 2_100 + i,
          actor: "firstmate",
          kind: "decided",
          text: `decision ${i}`,
          data: { payload: "x".repeat(512) },
        });
        events.insert({
          taskId: "t1",
          at: 2_300 + i,
          actor: "crewmate",
          kind: "progress",
          text: `step ${i}`,
        });
      }
      events.insert({
        taskId: "t1",
        at: 3_000,
        actor: "captain",
        kind: "card_resolved",
        text: "chose approve",
        ref: "card-1",
      });
      events.insert({
        taskId: "t1",
        at: 3_001,
        actor: "host",
        kind: "briefed",
        text: "second brief",
      });

      expect(events.listForKinds("t1", [])).toEqual([]);

      const prepare = vi.spyOn(db, "prepare");
      let twoKindSql: unknown;
      let oneKindSql: unknown;
      try {
        const twoKinds = tableRowsRead("task_events", () =>
          events.listForKinds("t1", ["card_resolved", "briefed", "briefed"]),
        );
        twoKindSql = prepare.mock.calls.at(-1)?.[0];
        expect(twoKinds.answer.map((event) => [event.kind, event.text])).toEqual([
          ["briefed", "first brief"],
          ["card_resolved", "chose approve"],
          ["briefed", "second brief"],
        ]);
        expect(twoKinds.rows).toHaveLength(3);

        const oneKind = tableRowsRead("task_events", () => events.listForKinds("t1", ["briefed"]));
        oneKindSql = prepare.mock.calls.at(-1)?.[0];
        expect(oneKind.answer.map((event) => event.text)).toEqual(["first brief", "second brief"]);
        expect(oneKind.rows).toHaveLength(2);
      } finally {
        prepare.mockRestore();
      }

      for (const [sql, params, expectedBranches] of [
        [twoKindSql, ["t1", "t1"], 2],
        [oneKindSql, ["t1"], 1],
      ] as const) {
        if (typeof sql !== "string") throw new Error("Expected a prepared SQL statement.");
        const plan = (
          db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]
        ).map((step) => step.detail);
        const tableSteps = plan.filter((step) => step.includes("task_events"));
        expect(tableSteps).toHaveLength(expectedBranches);
        expect(
          tableSteps.every((step) => step.includes("USING INDEX task_events_task_kind_at")),
        ).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it("filters notes by data key/value in SQLite via task_events_task_kind_at", () => {
    const db = openInMemoryDatabase();
    let now = 1_000;
    const tasks = new TaskService({ db, now: () => (now += 1) });
    try {
      seedTask(tasks, { id: "t1", title: "Close on work computer", status: "running" });
      const events = new TaskEventStore(db);
      for (let i = 0; i < 100; i += 1) {
        events.insert({
          taskId: "t1",
          at: 2_000 + i,
          actor: "firstmate",
          kind: "decided",
          text: `decision ${i}`,
          data: { payload: "y".repeat(512) },
        });
      }
      for (let i = 0; i < 20; i += 1) {
        events.insert({
          taskId: "t1",
          at: 3_000 + i,
          actor: "host",
          kind: "note",
          text: `other note ${i}`,
          data: { news: false, step: i },
        });
      }
      events.insert({
        taskId: "t1",
        at: 4_000,
        actor: "host",
        kind: "note",
        text: "leftovers on worker-a",
        data: { leftoversComputerId: "worker-a", leftovers: { stops: [], programs: [] } },
      });
      events.insert({
        taskId: "t1",
        at: 4_001,
        actor: "host",
        kind: "note",
        text: "leftovers on worker-b",
        data: { leftoversComputerId: "worker-b", leftovers: { stops: [], programs: [] } },
      });

      const prepare = vi.spyOn(db, "prepare");
      let sql: unknown;
      try {
        const read = tableRowsRead("task_events", () =>
          events.listNotesWith("t1", "leftoversComputerId", "worker-a"),
        );
        sql = prepare.mock.calls.at(-1)?.[0];
        expect(read.answer.map((event) => event.text)).toEqual(["leftovers on worker-a"]);
        expect(read.rows).toHaveLength(1);
      } finally {
        prepare.mockRestore();
      }

      if (typeof sql !== "string") throw new Error("Expected a prepared SQL statement.");
      const plan = (
        db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("t1", "leftoversComputerId", "worker-a") as {
          detail: string;
        }[]
      ).map((step) => step.detail);
      expect(plan.some((step) => step.includes("USING INDEX task_events_task_kind_at"))).toBe(true);
    } finally {
      db.close();
    }
  });

  it("works on a pre-migration database without task_events_task_kind_at", () => {
    const db = openInMemoryDatabase();
    let now = 1_000;
    const tasks = new TaskService({ db, now: () => (now += 1) });
    try {
      seedTask(tasks, { id: "legacy", title: "Pre-index profile", status: "running" });
      const events = new TaskEventStore(db);
      events.insert({
        taskId: "legacy",
        at: 2_000,
        actor: "host",
        kind: "briefed",
        text: "legacy brief",
      });
      events.insert({
        taskId: "legacy",
        at: 2_001,
        actor: "captain",
        kind: "card_resolved",
        text: "legacy decision",
        ref: "card-legacy",
      });
      events.insert({
        taskId: "legacy",
        at: 2_002,
        actor: "host",
        kind: "note",
        text: "legacy leftovers",
        data: { leftoversComputerId: "worker-legacy" },
      });
      db.exec("DROP INDEX task_events_task_kind_at");

      expect(events.listForKinds("legacy", ["note"]).map((event) => event.text)).toEqual([
        "legacy leftovers",
      ]);
      expect(
        events.listForKinds("legacy", ["briefed", "card_resolved"]).map((event) => event.kind),
      ).toEqual(["briefed", "card_resolved"]);
      expect(
        events.listNotesWith("legacy", "leftoversComputerId", "worker-legacy").map((e) => e.text),
      ).toEqual(["legacy leftovers"]);
    } finally {
      db.close();
    }
  });
});
