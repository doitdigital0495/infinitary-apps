/**
 * INA-574 Part 1 (put-off-projection-read): board/posture projections must read
 * put-off metadata once per `readProjection` pass using `CardStore.listPutOffRefs()`
 * (`SELECT id, put_off_json ...`), never decode card HTML bodies or run
 * `cardSchema.safeParse` during posture reads, deduplicate `holding(taskId)`
 * lookups per task, and invalidate the cached snapshot immediately on mutation.
 */
import { cardSchema } from "@shared/cards";
import type Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { CardStore } from "../storage/cardStore";
import { InboxStore } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { IdleLadder, type IdleLadderHost } from "./idleLadder";
import { PutOffs } from "./putOffs";
import { WorkPostures } from "./workPosture";

/** Record every SQL statement text executed on `db` during `run`. */
function sqlExecuted(db: Database.Database, run: () => void): string[] {
  const statement = Object.getPrototypeOf(db.prepare("SELECT 1")) as {
    all: (...args: unknown[]) => unknown[];
    get: (...args: unknown[]) => unknown;
    source?: string;
  };
  const { all, get } = statement;
  const queries: string[] = [];
  statement.all = function (this: { source?: string }, ...args: unknown[]) {
    if (this.source) queries.push(this.source);
    return all.apply(this, args);
  };
  statement.get = function (this: { source?: string }, ...args: unknown[]) {
    if (this.source) queries.push(this.source);
    return get.apply(this, args);
  };
  try {
    run();
  } finally {
    statement.all = all;
    statement.get = get;
  }
  return queries;
}

describe("put-off projection reads (INA-574 Part 1)", () => {
  it("runs one lightweight put-off SQL query and zero cardSchema parses across 165 active tasks", () => {
    const db = freshDatabase();
    let now = 1_700_000_000_000;
    const tasks = new TaskService({ db, strict: true, now: () => now });
    const cardStore = new CardStore(db);
    const inbox = new InboxStore(db, { now: () => now });
    const putOffs = new PutOffs({ now: () => now, tasks, cardStore, raise: () => {} });
    const ladder = new IdleLadder({
      now: () => now,
      tasks,
      inbox,
      servesTurn: () => false,
      runtime: () => undefined,
      openCards: () => [],
      threadsAwaitingAuthor: () => [],
      bypassesSupervision: () => false,
      notifyOp: () => {},
      recordSort: (_t, _ti, _w, _v, _r, _ru, effect) => effect(),
      steer: async () => {},
      raiseCard: () => {},
      withdrawCard: () => {},
      answerOwed: () => false,
      dispatchQueuedTask: async () => {},
      deliverLane: () => {},
      wakeDeadGate: () => {},
      completeContainers: () => {},
      broadcastCrewCounts: () => {},
      putOff: (taskId) => putOffs.witness(taskId),
      putOffAwaits: (taskId) => putOffs.awaits(taskId),
      cardPutOff: (cardId) => putOffs.kept(cardId) !== undefined,
      putOffsOnTasks: () => putOffs.onTasks(),
    } as IdleLadderHost);
    const postures = new WorkPostures({ tasks, inbox } as unknown as CrewSupervisorOptions, {
      now: () => now,
      witnesses: (taskId, at) => ladder.witnesses(taskId, at),
      heldBy: (record) => ladder.heldBy(record),
      runtime: () => undefined,
      putOffWait: (taskId) => putOffs.postureOf(taskId),
      outsideOwner: (record) => ladder.declaredOutside(record),
    });

    try {
      const awaited = seedTask(tasks, {
        id: "awaited-task",
        title: "Awaited dependency",
        status: "running",
      });
      const activeTasks: TaskRecord[] = [];
      for (let i = 0; i < 165; i += 1) {
        activeTasks.push(
          seedTask(tasks, {
            id: `active-${i}`,
            title: `Active task ${i}`,
            status: "idle",
          }),
        );
      }

      // 4 put-off cards covering all four kinds (close, date, event, word), including a >20 KB HTML body.
      const largeBody = `<p>${"x".repeat(21_203)}</p>`;
      const putOffSpecs = [
        {
          id: "card-putoff-close",
          taskId: activeTasks[0]!.id,
          body: largeBody,
          until: { kind: "close" as const, task: awaited.id },
        },
        {
          id: "card-putoff-date",
          taskId: activeTasks[1]!.id,
          body: "<p>Wait until tomorrow.</p>",
          until: { kind: "date" as const, at: now + 3_600_000 },
        },
        {
          id: "card-putoff-word",
          taskId: activeTasks[2]!.id,
          body: "<p>Wait for word.</p>",
          until: { kind: "word" as const },
        },
        {
          id: "card-putoff-event",
          taskId: activeTasks[3]!.id,
          body: "<p>Wait for email.</p>",
          until: { kind: "event" as const, integration: "gmail", event: "message" },
        },
      ];
      for (const spec of putOffSpecs) {
        now += 10;
        cardStore.upsert({
          id: spec.id,
          taskId: spec.taskId,
          author: "crewmate",
          priority: 0,
          title: `Put off ${spec.id}`,
          meta: "crewmate",
          body: spec.body,
          actions: [],
          status: "ready",
          createdAt: now,
        });
        cardStore.resolve(spec.id, "later");
        cardStore.keepPutOff(spec.id, {
          action: "later",
          until: spec.until,
          at: now,
          task: spec.taskId,
        });
      }

      // Unresolved card with put_off_json and resolved card with malformed put_off_json must be ignored.
      cardStore.upsert({
        id: "card-unresolved-putoff",
        taskId: activeTasks[4]!.id,
        author: "crewmate",
        priority: 0,
        title: "Still open",
        meta: "crewmate",
        body: "<p>Open</p>",
        actions: [],
        status: "ready",
        createdAt: now + 1,
      });
      cardStore.keepPutOff("card-unresolved-putoff", {
        action: "later",
        until: { kind: "word" },
        at: now + 1,
        task: activeTasks[4]!.id,
      });
      cardStore.upsert({
        id: "card-corrupt-putoff",
        taskId: activeTasks[5]!.id,
        author: "crewmate",
        priority: 0,
        title: "Corrupt",
        meta: "crewmate",
        body: "<p>Corrupt</p>",
        actions: [],
        status: "ready",
        createdAt: now + 2,
      });
      cardStore.resolve("card-corrupt-putoff", "later");
      db.prepare("UPDATE cards SET put_off_json = ? WHERE id = ?").run(
        "{not-json",
        "card-corrupt-putoff",
      );

      const safeParseSpy = vi.spyOn(cardSchema, "safeParse");
      const ownMovedSpy = vi.spyOn(tasks, "ownMovedAt");
      const results = new Map<string, ReturnType<WorkPostures["workPosture"]>>();
      let onTasksCount = 0;

      const startedAt = performance.now();
      const queries = sqlExecuted(db, () => {
        tasks.readProjection(() => {
          for (const record of activeTasks) {
            results.set(record.id, postures.workPosture(record));
          }
          onTasksCount = putOffs.onTasks().length;
        }, activeTasks);
      });
      const elapsedMs = performance.now() - startedAt;

      const putOffQueries = queries.filter((sql) => sql.includes("put_off_json"));
      const projectionSafeParseCalls = safeParseSpy.mock.calls.length;
      const projectionOwnMovedAtCalls = ownMovedSpy.mock.calls.length;
      expect(putOffQueries).toEqual([
        "SELECT id, put_off_json FROM cards WHERE put_off_json IS NOT NULL AND resolved_at IS NOT NULL ORDER BY created_at",
      ]);
      expect(queries.some((sql) => /SELECT \* FROM cards/i.test(sql))).toBe(false);
      expect(projectionSafeParseCalls).toBe(0);
      // Only the 4 tasks that actually hold put-off cards query ownMovedAt, once each.
      expect(projectionOwnMovedAtCalls).toBe(4);
      expect(onTasksCount).toBe(4);

      expect(results.get(activeTasks[0]!.id)).toEqual({ state: "idle", reason: "dependency" });
      expect(results.get(activeTasks[1]!.id)).toEqual({
        state: "idle",
        reason: "timed-wait",
        putOff: "date",
      });
      expect(results.get(activeTasks[2]!.id)).toEqual({
        state: "idle",
        reason: "captain",
        putOff: "word",
      });
      expect(results.get(activeTasks[3]!.id)).toEqual({
        state: "idle",
        reason: "inactive",
        putOff: "event",
        outside: "gmail",
      });
      expect(results.get(activeTasks[4]!.id)).toEqual({ state: "unknown", reason: "unobserved" });
      expect(results.get(activeTasks[5]!.id)).toEqual({ state: "unknown", reason: "unobserved" });

      // Full Card loading stays intact for callers that actually need bodies (forTask).
      safeParseSpy.mockClear();
      const full = putOffs.forTask(activeTasks[0]!.id);
      expect(full).toHaveLength(1);
      expect(full[0]!.card.body).toBe(largeBody);
      expect(safeParseSpy).toHaveBeenCalledTimes(1);

      console.info(
        JSON.stringify({
          intent: "INA-574 Part 1 put-off projection read",
          activeTasks: activeTasks.length,
          putOffCards: putOffSpecs.length,
          putOffQueries: putOffQueries.length,
          cardSchemaSafeParseCalls: projectionSafeParseCalls,
          ownMovedAtCalls: projectionOwnMovedAtCalls,
          elapsedMs: Number(elapsedMs.toFixed(3)),
        }),
      );
      safeParseSpy.mockRestore();
      ownMovedSpy.mockRestore();
    } finally {
      db.close();
    }
  });

  it("invalidates the cached projection snapshot on keep, raiseCard, noteRowsOut, resolve, reopen, deleteForTask, and task close", () => {
    const db = freshDatabase();
    let now = 1_700_000_000_000;
    const tasks = new TaskService({ db, strict: true, now: () => now });
    const cardStore = new CardStore(db);
    const inbox = new InboxStore(db, { now: () => now });
    const raised: string[] = [];
    const putOffs = new PutOffs({
      now: () => now,
      tasks,
      cardStore,
      raise: (card) => raised.push(card.id),
    });

    try {
      const taskA = seedTask(tasks, { id: "task-a", title: "Task A", status: "idle" });
      const taskB = seedTask(tasks, { id: "task-b", title: "Task B", status: "idle" });
      const cardA = {
        id: "card-a",
        taskId: taskA.id,
        author: "crewmate" as const,
        priority: 0,
        title: "Card A",
        meta: "crewmate",
        body: "<p>A</p>",
        actions: [],
        status: "ready" as const,
        createdAt: now,
      };
      cardStore.upsert(cardA);
      cardStore.upsert({
        id: "card-b",
        taskId: taskB.id,
        author: "crewmate",
        priority: 0,
        title: "Card B",
        meta: "crewmate",
        body: "<p>B</p>",
        actions: [],
        status: "ready",
        createdAt: now + 1,
      });

      tasks.readProjection(() => {
        expect(putOffs.postureOf(taskA.id)).toBeUndefined();

        // PutOffs.keep and cardStore.resolve invalidate an active projection snapshot.
        putOffs.keep(cardA, "later", { kind: "word" });
        expect(putOffs.postureOf(taskA.id)).toBeUndefined();
        cardStore.resolve("card-a", "later");
        expect(putOffs.postureOf(taskA.id)).toEqual({ kind: "word" });

        // PutOffs.raiseCard clears the put-off and invalidates an active projection snapshot.
        expect(putOffs.raiseCard("card-a")).toBe(true);
        expect(raised).toEqual(["card-a"]);
        expect(putOffs.postureOf(taskA.id)).toBeUndefined();
        expect(putOffs.onTasks()).toEqual([]);

        // noteRowsOut marks moved and invalidates the snapshot immediately.
        putOffs.keep(cardA, "later", { kind: "word" });
        expect(putOffs.postureOf(taskA.id)).toEqual({ kind: "word" });
        now += 1_000;
        inbox.enqueue(taskA.id, "Go on.");
        const rows = inbox.pending(taskA.id, now);
        putOffs.noteRowsOut(taskA.id, rows);
        expect(putOffs.postureOf(taskA.id)).toBeUndefined();
        expect(putOffs.onTasks()).toHaveLength(1);

        // reopen clears put_off_json and invalidates the snapshot.
        cardStore.reopen("card-a");
        expect(putOffs.onTasks()).toEqual([]);

        // deleteForTask removes put-off rows and invalidates the snapshot.
        cardStore.resolve("card-b", "later");
        cardStore.keepPutOff("card-b", {
          action: "later",
          until: { kind: "date", at: now + 60_000 },
          at: now,
          task: taskB.id,
        });
        expect(putOffs.postureOf(taskB.id)).toEqual({ kind: "date" });
        cardStore.deleteForTask(taskB.id);
        expect(putOffs.postureOf(taskB.id)).toBeUndefined();

        // Closing a task inside a projection lets go of its put-off with zero cardSchema parses.
        cardStore.resolve("card-a", "later");
        putOffs.keep(cardA, "later", { kind: "word" });
        expect(putOffs.postureOf(taskA.id)).toEqual({ kind: "word" });
        const safeParseSpy = vi.spyOn(cardSchema, "safeParse");
        tasks.close(taskA.id, { status: "done", reason: "merged", actor: "captain" });
        expect(safeParseSpy).toHaveBeenCalledTimes(0);
        expect(putOffs.postureOf(taskA.id)).toBeUndefined();
        expect(putOffs.onTasks()).toEqual([]);
        safeParseSpy.mockRestore();
      });
    } finally {
      db.close();
    }
  });
});
