import type { DecisionRecord } from "@shared/provenance";
import { describe, expect, it } from "vitest";
import { openInMemoryDatabase } from "../storage/db";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { isOutageRow, OUTAGE_RUN_TURNS, OUTAGE_WAIT_MS } from "./outageRuns";
import { Scheduler } from "./scheduler";
import { renderWake } from "./wakes";

// SCR-823's case: the first mate took no turn for over an hour, and when turns
// resumed six automation runs were marked handled without their work.
const MIN = 60_000;
const OUTAGE_START = Date.UTC(2026, 11, 18, 7, 58);
const RESUMED = Date.UTC(2026, 11, 18, 9, 14);

function setup() {
  const db = openInMemoryDatabase();
  const store = new ScheduleStore(db);
  const inbox = new InboxStore(db);
  const scheduler = new Scheduler({
    store,
    // The host's own queue, which drops a wake that repeats the last acked one.
    notify: (wake, origin) => inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin),
    inbox,
    broadcastEvent: () => {},
    now: () => OUTAGE_START,
  });
  return { store, inbox, scheduler };
}

/** A clean turn that served these inbox rows, as the first mate's turn end records it. */
function turn(
  startedAt: number,
  inboxIds: number[],
  work: {
    tasks?: string[];
    toolCalls?: DecisionRecord["disposition"]["toolCalls"];
  } = {},
): DecisionRecord {
  return {
    schema: 1,
    decision: "d-outage",
    startedAt,
    endedAt: startedAt + MIN,
    producer: {
      actor: "firstmate",
      role: "firstmate",
      model: null,
      accountId: null,
      thinkingLevel: null,
    },
    contract: { version: "1", promptSha: null, toolsSha: null },
    trigger: "wake",
    served: {
      sessionFile: null,
      prompt: {
        textSha256: "",
        entryId: null,
        parentEntryId: null,
        frame: null,
        segments: inboxIds.map((inboxId) => ({
          kind: "wake" as const,
          origin: "scheduled" as const,
          length: 1,
          inboxId,
        })),
        prefix: null,
      },
      steers: [],
    },
    disposition: {
      outcome: "clean",
      error: null,
      inbox: "acked",
      asks: [],
      toolCalls: work.toolCalls ?? [],
      cards: [],
      tasks: work.tasks ?? [],
      verdict: null,
      outcomeId: null,
      handoffInboxId: null,
    },
  };
}

const read = { id: "call-1", name: "tasks", isError: false };

describe("an automation run that waited out an outage", () => {
  function sixRuns() {
    const f = setup();
    const names = ["board", "heartbeat", "ci", "balance-a", "balance-b", "stuck"];
    const ids = names.map(
      (name) => f.scheduler.create({ kind: "every", minutes: 60 }, name, true).id,
    );
    // The app is first heard from again after the outage: each rule is due long since.
    f.scheduler.tick(RESUMED, { catchUp: true });
    return { ...f, ids };
  }

  /** The turn end: the host acks what the turn served, then notes the decision. */
  function end(f: ReturnType<typeof setup>, rowIds: number[], record: DecisionRecord) {
    f.inbox.ack(rowIds);
    f.scheduler.noteDecision(record, "Found: nothing needed me.");
  }

  it("stays open, offered again on its own row, when the turn that read it did nothing", () => {
    const f = sixRuns();
    const rows = f.inbox.allFor(FIRSTMATE_RECIPIENT);
    expect(rows).toHaveLength(6);
    const [row] = rows;
    if (!row) throw new Error("no row");
    end(f, [row.id], turn(RESUMED + MIN, [row.id]));

    const waiting = f.store.waiting();
    expect(waiting).toHaveLength(6);
    const again = f.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .filter((r) => !rows.some((o) => o.id === r.id));
    expect(again).toHaveLength(1);
    expect(renderWake(again[0] as never)).toContain("offered again");
    expect(f.store.runByInbox(again[0]?.id ?? -1)?.delivery).toBe("waiting");
  });

  it("is handled once its turn made a tool call", () => {
    const f = sixRuns();
    const [row] = f.inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!row) throw new Error("no row");
    end(f, [row.id], turn(RESUMED + MIN, [row.id], { toolCalls: [read] }));
    expect(f.store.waiting()).toHaveLength(5);
    expect(f.store.runByInbox(row.id)?.delivery).toBe("handled");
  });

  it("is offered again when one turn served several runs and started none of their own work", () => {
    const f = sixRuns();
    const rows = f.inbox.allFor(FIRSTMATE_RECIPIENT);
    end(
      f,
      rows.map((r) => r.id),
      turn(
        RESUMED + MIN,
        rows.map((r) => r.id),
        { toolCalls: [read] },
      ),
    );
    // A shared turn attributes a tool call to no run: all six are offered again.
    expect(f.store.waiting()).toHaveLength(6);
  });

  it("settles as handled after its last allowed turn, so a model that never acts cannot loop", () => {
    const f = sixRuns();
    const first = f.store.waiting()[0]?.id ?? -1;
    for (let n = 1; n <= OUTAGE_RUN_TURNS; n += 1) {
      const inboxId = f.store.waiting()[0]?.inboxId;
      if (inboxId == null) throw new Error("no row");
      end(f, [inboxId], turn(RESUMED + n * 2 * MIN, [inboxId]));
    }
    expect(f.store.waiting()).toHaveLength(5);
    expect(f.store.waiting().some((run) => run.id === first)).toBe(false);
  });

  it("offers a lone run again on each turn, though the inbox drops a repeat of the last acked wake", () => {
    const f = setup();
    const rule = f.scheduler.create({ kind: "every", minutes: 60 }, "lone", true);
    f.scheduler.tick(RESUMED, { catchUp: true });
    for (let n = 1; n < OUTAGE_RUN_TURNS; n += 1) {
      const inboxId = f.store.waiting()[0]?.inboxId;
      if (inboxId == null) throw new Error("no row");
      end(f, [inboxId], turn(RESUMED + n * 2 * MIN, [inboxId]));
      expect(f.store.waiting()).toHaveLength(1);
    }
    expect(f.store.waiting()[0]?.scheduleId).toBe(rule.id);
  });

  it("offers a run again that waited fifteen minutes with no catch-up", () => {
    const f = setup();
    const rule = f.scheduler.create({ kind: "every", minutes: 60 }, "late", true);
    f.scheduler.tick(rule.nextFire + 1);
    const [row] = f.inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!row) throw new Error("no row");
    end(f, [row.id], turn(rule.nextFire + OUTAGE_WAIT_MS + MIN, [row.id]));
    expect(f.store.waiting()).toHaveLength(1);
  });

  it("is offered again when its turn's only tool calls failed", () => {
    const f = sixRuns();
    const [row] = f.inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!row) throw new Error("no row");
    end(
      f,
      [row.id],
      turn(RESUMED + MIN, [row.id], {
        toolCalls: [{ ...read, isError: true }],
      }),
    );
    expect(f.store.waiting()).toHaveLength(6);
  });

  it("is offered again when a captain's words shared its turn and a tool call answered them", () => {
    const f = sixRuns();
    const [row] = f.inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!row) throw new Error("no row");
    const shared = turn(RESUMED + MIN, [row.id], { toolCalls: [read] });
    shared.served?.prompt.segments.push({
      kind: "user",
      origin: "captain",
      length: 1,
    });
    end(f, [row.id], shared);
    expect(f.store.waiting()).toHaveLength(6);
  });

  it("keeps a one-time rule's run open and its rule in Automation until the first mate acts", () => {
    const f = setup();
    const at = OUTAGE_START + 10 * MIN;
    const rule = f.scheduler.create({ kind: "once", at }, "remind me about the cert", true);
    f.scheduler.tick(RESUMED, { catchUp: true });
    const [row] = f.inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!row) throw new Error("no row");
    end(f, [row.id], turn(RESUMED + MIN, [row.id]));
    expect(f.store.waiting()).toHaveLength(1);
    expect(f.store.get(rule.id)?.state).toBe("completed");
  });

  it("offers a run again after a restart with a wake the inbox does not take for the last one", () => {
    const f = setup();
    f.scheduler.create({ kind: "every", minutes: 60 }, "lone", true);
    f.scheduler.tick(RESUMED, { catchUp: true });
    const first = f.store.waiting()[0]?.inboxId;
    if (first == null) throw new Error("no row");
    end(f, [first], turn(RESUMED + MIN, [first]));
    const second = f.store.waiting()[0]?.inboxId;
    if (second == null) throw new Error("no row");
    // The turn count lives in memory, so a restarted scheduler offers "again 1" once more.
    const restarted = new Scheduler({
      store: f.store,
      notify: (wake, origin) => f.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin),
      inbox: f.inbox,
      broadcastEvent: () => {},
      now: () => OUTAGE_START,
    });
    f.inbox.ack([second]);
    restarted.noteDecision(turn(RESUMED + 2 * MIN, [second]));
    expect(f.store.waiting()).toHaveLength(1);
    expect(f.store.waiting()[0]?.inboxId).not.toBe(second);
  });

  it("settles a run whose rule was paused meanwhile instead of offering it again", () => {
    const f = sixRuns();
    const [row] = f.inbox.allFor(FIRSTMATE_RECIPIENT);
    const run = f.store.runByInbox(row?.id ?? -1);
    if (!row || !run) throw new Error("no row");
    const rule = f.store.get(run.scheduleId);
    if (!rule) throw new Error("no rule");
    f.store.save({ ...rule, state: "paused" });
    end(f, [row.id], turn(RESUMED + MIN, [row.id]));
    expect(f.store.runByInbox(row.id)?.delivery).toBe("handled");
  });

  it.each([
    ["a draft", { state: "draft" as const }],
    ["edited since the run", { revision: 99 }],
  ])("settles a run whose rule became %s instead of offering it again", (_name, change) => {
    const f = sixRuns();
    const [row] = f.inbox.allFor(FIRSTMATE_RECIPIENT);
    const run = f.store.runByInbox(row?.id ?? -1);
    if (!row || !run) throw new Error("no row");
    const rule = f.store.get(run.scheduleId);
    if (!rule) throw new Error("no rule");
    f.store.save({ ...rule, ...change });
    end(f, [row.id], turn(RESUMED + MIN, [row.id]));
    expect(f.store.runByInbox(row.id)?.delivery).toBe("handled");
  });

  it("is told apart from a fresh run by the lane, whichever way it waited", () => {
    const wake = (facts: Partial<{ catchUp: boolean; again: number; missed: number }>) => ({
      createdAt: RESUMED,
      facts: {
        kind: "scheduled" as const,
        prompt: "p",
        catchUp: false,
        ...facts,
      },
    });
    expect(isOutageRow(wake({}), RESUMED + MIN)).toBe(false);
    expect(isOutageRow(wake({}), RESUMED + OUTAGE_WAIT_MS)).toBe(true);
    expect(isOutageRow(wake({ catchUp: true }), RESUMED)).toBe(true);
    expect(isOutageRow(wake({ missed: 1 }), RESUMED)).toBe(true);
    expect(isOutageRow(wake({ again: 1 }), RESUMED)).toBe(true);
  });

  it("leaves a fresh run settled on acknowledgement, as before", () => {
    const f = setup();
    const rule = f.scheduler.create({ kind: "every", minutes: 60 }, "fresh", true);
    f.scheduler.tick(rule.nextFire + 1);
    const [row] = f.inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!row) throw new Error("no row");
    expect(OUTAGE_WAIT_MS).toBeGreaterThan(MIN);
    f.inbox.ack([row.id]);
    f.scheduler.noteDecision(turn(rule.nextFire + 2, [row.id]));
    expect(f.store.waiting()).toHaveLength(0);
  });
});
