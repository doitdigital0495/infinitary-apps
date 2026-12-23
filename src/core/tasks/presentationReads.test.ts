import { expect, it } from "vitest";
import { freshDatabase, rowsRead, statementsRun } from "../../../tests/helpers/database";
import { FIRSTMATE_RECIPIENT, INBOX_ATTEMPT_MAX, InboxStore } from "../storage/inboxStore";
import { setPendingQueryIndexes } from "../storage/indexReadiness";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";

/**
 * INA-462: a presentation pass asked one statement per live task for its
 * lane, its live parts and its newest report, which stopped the main thread
 * on a record with 359 live tasks. The approved fix reads each once for all
 * of them inside one projection, and answers what the one-task reads answer.
 */

const NOW = Date.UTC(2026, 11, 22, 18, 0, 0);
const MINUTE = 60_000;
/** How far back a waiting message still counts as moving work, as the pass asks it. */
const SINCE = NOW - 15 * MINUTE;

function world() {
  const db = freshDatabase();
  const clock = { now: NOW };
  const now = () => clock.now;
  const inbox = new InboxStore(db, { now });
  const tasks = new TaskService({ db, now, readFacts: (read) => inbox.readProjection(read) });
  const at = (minutesAgo: number, write: () => void) => {
    clock.now = NOW - minutesAgo * MINUTE;
    write();
    clock.now = NOW;
  };
  const crewmate = (id: string) =>
    seedTask(tasks, { id, title: `Export the ${id} records`, status: "running" });
  const part = (parentId: string) =>
    seedTask(tasks, {
      id: `${parentId}-part`,
      title: `Check the ${parentId} export`,
      status: "running",
      parentId,
    });
  const report = (id: string, observation: string) =>
    tasks.turns.recordReport(id, {
      text: "The export waits on the vendor.",
      declared: { workWait: { observation, cheapestWay: "Use last week's file." } },
    });
  /** What the pass reads of one crewmate. */
  const passFacts = (id: string) => ({
    stuck: inbox.stuck(id),
    outage: inbox.outage(id),
    fresh: inbox.deliverable(id, INBOX_ATTEMPT_MAX, SINCE).map((row) => row.text),
    parts: tasks.graph.openChildren(id).map((child) => child.id),
    report: tasks.turns.newestReportWait(id),
  });
  /** The same, with every waiting message however old. */
  const facts = (id: string) => ({
    ...passFacts(id),
    waiting: inbox.deliverable(id, INBOX_ATTEMPT_MAX).map((row) => row.text),
  });
  return { db, inbox, tasks, at, crewmate, part, report, passFacts, facts };
}

it("answers for each crewmate in one projection what each answers alone", () => {
  const { db, inbox, tasks, at, crewmate, part, report, facts } = world();
  try {
    const lanes: Record<string, (id: string) => void> = {
      quiet: () => {},
      fresh: (id) => at(2, () => inbox.enqueue(id, "Use the new column order.")),
      stale: (id) => at(60, () => inbox.enqueue(id, "Look at the footer again.")),
      served: (id) => at(2, () => inbox.markDelivered([inbox.enqueue(id, "Carry on.")])),
      retrying: (id) =>
        at(60, () => {
          const row = inbox.enqueue(id, "Add the totals row.");
          inbox.markDelivered([row]);
          inbox.releaseAfterProviderFailure([row], { refusal: "overloaded" });
        }),
      stuck: (id) =>
        at(3, () => {
          const row = inbox.enqueue(id, "Add the totals row.");
          inbox.markDelivered([row]);
          inbox.releaseAfterProviderFailure([row], { refusal: "overloaded" });
          inbox.holdStuck(id);
        }),
      "crash-held": (id) =>
        at(3, () => {
          inbox.enqueue(id, "Rename the sheet.");
          inbox.holdStuck(id, 2);
          inbox.enqueue(id, "And its tab.");
        }),
      escalated: (id) => at(2, () => inbox.markEscalated(inbox.enqueue(id, "Try once more."))),
      spent: (id) =>
        at(2, () => inbox.spend(inbox.enqueue(id, "Try once more."), INBOX_ATTEMPT_MAX)),
    };
    const ids = Object.keys(lanes);
    for (const id of ids) {
      crewmate(id);
      lanes[id]?.(id);
    }
    part("fresh");
    part("stuck");
    tasks.close("stuck-part", { status: "done", reason: "settled", actor: "host" });
    at(30, () => report("fresh", "The vendor's export is late."));
    at(10, () => report("fresh", "The vendor answered."));
    at(10, () => tasks.turns.recordReport("quiet", { text: "The export is ready." }));

    const alone = new Map(ids.map((id) => [id, facts(id)]));
    // The fixture reaches each state the pass tells apart.
    expect(alone.get("fresh")).toMatchObject({
      fresh: ["Use the new column order."],
      parts: ["fresh-part"],
      report: { at: NOW - 10 * MINUTE, workWait: { observation: "The vendor answered." } },
    });
    expect(alone.get("stale")).toMatchObject({
      fresh: [],
      waiting: ["Look at the footer again."],
      report: undefined,
    });
    expect(alone.get("retrying")?.outage).toEqual({ failures: 1, since: NOW - 60 * MINUTE });
    expect(alone.get("stuck")).toMatchObject({
      stuck: { since: NOW - 3 * MINUTE, refusals: 1 },
      waiting: [],
      parts: [],
    });
    expect(alone.get("crash-held")?.stuck).toMatchObject({ crashes: 2 });
    expect(alone.get("quiet")?.report).toEqual({ at: NOW - 10 * MINUTE });

    // Each crewmate comes first once: the first asked is read alone, the rest from the shared read.
    for (const first of ids) {
      const order = [first, ...ids.filter((id) => id !== first)];
      const together = tasks.readProjection(() => new Map(order.map((id) => [id, facts(id)])));
      for (const id of ids)
        expect(together.get(id), `${id}, ${first} first`).toEqual(alone.get(id));
    }
  } finally {
    db.close();
  }
});

it("reads the lanes, live parts and reports of twelve crewmates in as many statements as three", () => {
  const { db, inbox, tasks, at, crewmate, part, report, passFacts } = world();
  try {
    const add = (from: number, to: number) => {
      for (let index = from; index < to; index += 1) {
        const id = `export-${index}`;
        crewmate(id);
        part(id);
        at(60, () => inbox.enqueue(id, "Look at the footer again."));
        at(2, () => inbox.enqueue(id, "Use the new column order."));
        at(10, () => report(id, "The vendor's export is late."));
      }
    };
    const pass = (ids: string[]) =>
      statementsRun(db, () =>
        tasks.readProjection(() => {
          for (const id of ids)
            expect(passFacts(id)).toMatchObject({
              stuck: undefined,
              outage: { failures: 0 },
              fresh: ["Use the new column order."],
              parts: [`${id}-part`],
              report: { at: NOW - 10 * MINUTE },
            });
        }),
      );
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `export-${index}`);
    add(0, 3);
    pass(ids(3));
    const three = pass(ids(3));
    add(3, 12);
    pass(ids(12));
    const twelve = pass(ids(12));
    expect(three.length).toBeGreaterThan(0);
    expect(twelve).toEqual(three);
  } finally {
    db.close();
  }
});

it("copies no message the pass drops: none out of attempts, none on a service's own lane", () => {
  const { db, inbox, at, crewmate } = world();
  try {
    inbox.reserveServiceRecipient("corrections");
    const ids = ["invoices", "orders", "refunds"];
    for (const id of ids) {
      crewmate(id);
      at(2, () => inbox.enqueue(id, "Use the new column order."));
    }
    const fresh = (id: string) =>
      inbox.deliverable(id, INBOX_ATTEMPT_MAX, SINCE).map((row) => row.text);
    const pass = () =>
      rowsRead(db, () =>
        inbox.readProjection(() => {
          for (const id of ids) expect(fresh(id)).toEqual(["Use the new column order."]);
        }),
      );
    // The first crewmate's own message, then all three crewmates' at once.
    expect(pass()).toBe(4);

    for (const id of ids)
      at(2, () => inbox.spend(inbox.enqueue(id, "Try once more."), INBOX_ATTEMPT_MAX));
    for (const service of [FIRSTMATE_RECIPIENT, "corrections"])
      at(2, () => inbox.enqueue(service, "The export is late."));
    expect(pass()).toBe(4);

    // Left out of the shared read, a service still reads its own lane.
    inbox.readProjection(() => {
      for (const id of ids) fresh(id);
      expect(fresh("corrections")).toEqual(["The export is late."]);
    });
  } finally {
    db.close();
  }
});

// The pass reads the clock for each crewmate, so its bound moves on under the shared read.
it("holds each crewmate's guidance to the bound it was asked with, whatever bound was shared", () => {
  const { db, inbox, tasks, at, crewmate } = world();
  try {
    const ids = ["invoices", "orders", "refunds"];
    for (const id of ids) {
      crewmate(id);
      at(20, () => inbox.enqueue(id, "Look at the footer again."));
      at(10, () => inbox.enqueue(id, "Use the new column order."));
    }
    const since = (id: string, minutes: number) =>
      inbox
        .deliverable(id, INBOX_ATTEMPT_MAX, NOW - minutes * MINUTE)
        .map((row) => row.text)
        .sort();
    tasks.readProjection(() => {
      for (const id of ids) expect(since(id, 15)).toEqual(["Use the new column order."]);
      expect(since("refunds", 5)).toEqual([]);
      expect(since("refunds", 30)).toEqual([
        "Look at the footer again.",
        "Use the new column order.",
      ]);
    });
  } finally {
    db.close();
  }
});

// Desktop opens an updated record before it builds a new index, so a pass can come first.
it("reads each lane on its own, never the whole inbox, until the lanes index is built", () => {
  const { db, inbox, tasks, at, crewmate, facts } = world();
  try {
    const ids = ["invoices", "orders", "refunds"];
    for (const id of ids) {
      crewmate(id);
      at(2, () => inbox.enqueue(id, "Use the new column order."));
    }
    at(3, () => inbox.holdStuck("orders"));
    const read = () => tasks.readProjection(() => ids.map((id) => facts(id)));
    const built = read();
    db.exec("DROP INDEX inbox_lanes");
    setPendingQueryIndexes(db, ["inbox_lanes"]);
    let pending: unknown;
    const ran = statementsRun(db, () => {
      pending = read();
    });
    expect(pending).toEqual(built);
    const ofInbox = ran.filter((sql) => /FROM inbox\b/.test(sql));
    expect(ofInbox.length).toBeGreaterThan(0);
    expect(ofInbox.filter((sql) => !/recipient = \?/.test(sql))).toEqual([]);
  } finally {
    db.close();
  }
});

it("reads a message, a part and a report written after the shared read", () => {
  const { db, inbox, tasks, crewmate, part, report, facts } = world();
  try {
    for (const id of ["invoices", "orders", "refunds"]) crewmate(id);
    tasks.readProjection(() => {
      for (const id of ["invoices", "orders", "refunds"])
        expect(facts(id)).toMatchObject({ waiting: [], parts: [], report: undefined });

      const row = inbox.enqueue("orders", "Use the new column order.");
      part("orders");
      report("orders", "The vendor's export is late.");
      facts("invoices");
      expect(facts("orders")).toMatchObject({
        fresh: ["Use the new column order."],
        parts: ["orders-part"],
        report: { at: NOW, workWait: { observation: "The vendor's export is late." } },
      });

      inbox.markDelivered([row]);
      tasks.close("orders-part", { status: "done", reason: "settled", actor: "host" });
      facts("invoices");
      expect(facts("orders")).toMatchObject({ waiting: [], parts: [] });

      // A write taken back leaves no trace, though the lanes were read inside it.
      expect(() =>
        inbox.transaction(() => {
          inbox.enqueue("refunds", "Never sent.");
          facts("invoices");
          expect(facts("refunds").waiting).toEqual(["Never sent."]);
          throw new Error("taken back");
        }),
      ).toThrow("taken back");
      facts("invoices");
      expect(facts("refunds").waiting).toEqual([]);
    });
  } finally {
    db.close();
  }
});
