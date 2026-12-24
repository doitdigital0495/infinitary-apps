import type { LeftoversReport } from "@shared/leftoverPrograms";
import { describe, expect, it, vi } from "vitest";
import { tableRowsReadSettled } from "../../../tests/helpers/tableRowsRead";
import { openInMemoryDatabase } from "../storage/db";
import type { KeptJobs } from "../tasks/keptJobs";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { PlacedCloses } from "./placedCloses";
import type { WorkDevices } from "./workDevices";

// INA-574 part narrow-timeline-reads: closeThere must deduplicate leftovers
// notes without scanning unrelated task_events history.
describe("PlacedCloses narrow leftovers deduplication", () => {
  function setup(initialReport: LeftoversReport) {
    const db = openInMemoryDatabase();
    let now = 1_000;
    let currentReport = initialReport;
    const tick = () => {
      now += 1;
      return now;
    };
    const tasks = new TaskService({ db, now: tick });
    seedTask(tasks, {
      id: "remote-1",
      title: "Remote build",
      status: "completed",
      deviceId: "worker-1",
    });
    for (let i = 0; i < 150; i += 1) {
      tasks.noteProgress("remote-1", `Progress ${i}`);
      db.prepare(
        "INSERT INTO task_events (task_id, at, actor, kind, text, data_json, feed) VALUES (?, ?, 'firstmate', 'decided', ?, ?, 0)",
      ).run("remote-1", tick(), `decision ${i}`, JSON.stringify({ detail: "q".repeat(512) }));
    }
    for (let i = 0; i < 15; i += 1) {
      tasks.note("remote-1", `Unrelated note ${i}`, { news: false, data: { step: i } });
    }
    const devices = {
      ask: vi.fn(async () => ({ ok: true, leftovers: currentReport })),
      inReach: () => true,
      version: () => ({ contract: "99.0.0" }),
    } as unknown as WorkDevices;
    const keptJobs = { record: vi.fn() } as unknown as KeptJobs;
    const makeCloses = () =>
      new PlacedCloses({
        tasks,
        devices,
        keptJobs,
        listsStops: () => true,
        log: () => {},
      });
    const setReport = (next: LeftoversReport) => {
      currentReport = next;
    };
    return { db, tasks, makeCloses, setReport };
  }

  it("records leftovers once and deduplicates across restarts without reading unrelated events", async () => {
    const report: LeftoversReport = {
      stops: [{ label: "dev server", outcome: "ran" }],
      programs: [],
      holders: "checked",
    };
    const { db, tasks, makeCloses, setReport } = setup(report);
    try {
      const firstRead = await tableRowsReadSettled("task_events", () =>
        makeCloses().closeThere("worker-1", "remote-1"),
      );
      // First close has no prior leftovers note for worker-1, so zero event rows are read
      // (writing the new note runs only a COUNT(*) compaction check).
      expect(firstRead.rows.filter((row) => "kind" in row)).toEqual([]);
      expect(tasks.notesWith("remote-1", "leftoversComputerId", "worker-1")).toHaveLength(1);

      // Fresh PlacedCloses instance (simulating restart) deduplicates via SQLite note read alone.
      const secondRead = await tableRowsReadSettled("task_events", () =>
        makeCloses().closeThere("worker-1", "remote-1"),
      );
      expect(secondRead.rows).toHaveLength(1);
      expect(secondRead.rows[0]?.kind).toBe("note");
      expect(tasks.notesWith("remote-1", "leftoversComputerId", "worker-1")).toHaveLength(1);

      // A different leftovers report from the same computer is not falsely deduplicated.
      setReport({
        stops: [{ label: "db container", outcome: "failed", exitCode: 1 }],
        programs: [],
        holders: "checked",
      });
      await makeCloses().closeThere("worker-1", "remote-1");
      expect(tasks.notesWith("remote-1", "leftoversComputerId", "worker-1")).toHaveLength(2);

      // A leftovers report from another computer is not falsely deduplicated.
      await makeCloses().closeThere("worker-2", "remote-1");
      expect(tasks.notesWith("remote-1", "leftoversComputerId", "worker-2")).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
