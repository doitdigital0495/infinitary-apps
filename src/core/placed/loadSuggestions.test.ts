import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { describe, expect, it } from "vitest";
import { learningKind } from "../../../scripts/heavy-run-place";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { loadAxi, peakLine } from "../axi/loadCommands";
import { JobManager, withJobStop } from "../jobs/jobManager";
import { openInMemoryDatabase } from "../storage/db";
import { keptLoadRunOf } from "../tasks/keptLoadRuns";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { ComputerLoads } from "./computerLoads";
import { LoadLine, workLoadLine } from "./loadLine";
import {
  capSuggestionBytes,
  computeSuggestion,
  LoadSuggestionBook,
  percentile95,
  SUGGESTION_WINDOW_MAX,
  SuggestionCache,
  type SuggestionRun,
} from "./loadSuggestions";

const MIB = 1024 ** 2;

function makeRun(
  overrides: Partial<SuggestionRun> & { peakMiB?: number; askMiB?: number },
): SuggestionRun {
  const { peakMiB, askMiB, ...rest } = overrides;
  return {
    id: rest.id ?? randomUUID(),
    project: rest.project ?? "proj-infinitary",
    kind: rest.kind ?? "vitest",
    os: rest.os ?? "linux",
    how: rest.how ?? "released",
    askBytes: rest.askBytes ?? (askMiB ?? 3072) * MIB,
    peakBytes: rest.peakBytes !== undefined ? rest.peakBytes : (peakMiB ?? 2000) * MIB,
    readings: rest.readings ?? 10,
    peakBasis: "peakBasis" in rest ? rest.peakBasis : "proportional",
    ended: rest.ended ?? 1_000,
  };
}

// Intent: MIKO-167 approved plan part fork-learned-asks — learn heavy-run memory asks per
// (project, kind, os) from p95 of last 20 whole-tree peaks + 25% (min 5 runs), with guards
// for pre-whole-tree peaks, cancelled runs, overruns, and computer capacity cap.
describe("computeSuggestion and guards", () => {
  it("returns undefined with fewer than 5 completed whole-tree runs", () => {
    const four = Array.from({ length: 4 }, (_, i) => makeRun({ peakMiB: 2000, ended: i + 1 }));
    expect(computeSuggestion(four)).toBeUndefined();
  });

  it("computes 95th percentile of last 20 completed peaks plus 25%, rounded up to whole MiB", () => {
    const five = [1000, 1200, 1400, 1600, 2000].map((peakMiB, i) =>
      makeRun({ peakMiB, ended: i + 1 }),
    );
    // p95 of 5 = 2000 MiB; +25% = 2500 MiB
    expect(computeSuggestion(five)).toEqual({ memoryBytes: 2500 * MIB, runs: 5 });

    // 20 runs: 18 at 2000 MiB, 1 at 3000 MiB, 1 at 4000 MiB (none passed its ask of 6000 MiB)
    // p95 of 20 = 19th sorted = 3000 MiB; +25% = 3750 MiB
    const twenty = [
      ...Array.from({ length: 18 }, (_, i) =>
        makeRun({ peakMiB: 2000, askMiB: 6000, ended: i + 1 }),
      ),
      makeRun({ peakMiB: 3000, askMiB: 6000, ended: 19 }),
      makeRun({ peakMiB: 4000, askMiB: 6000, ended: 20 }),
    ];
    expect(percentile95(twenty.map((r) => r.peakBytes ?? 0))).toBe(3000 * MIB);
    expect(computeSuggestion(twenty)).toEqual({ memoryBytes: 3750 * MIB, runs: 20 });

    // 25 runs: first 5 at 8000 MiB slide out of the last-20 window
    const twentyFive = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeRun({ peakMiB: 8000, askMiB: 9000, ended: i + 1 }),
      ),
      ...Array.from({ length: SUGGESTION_WINDOW_MAX }, (_, i) =>
        makeRun({ peakMiB: 1600, askMiB: 4000, ended: i + 6 }),
      ),
    ];
    expect(computeSuggestion(twentyFive)).toEqual({ memoryBytes: 2000 * MIB, runs: 20 });
  });

  it("ignores peaks recorded before whole-tree measurement (no peakBasis) and unmeasured runs", () => {
    const legacy = Array.from({ length: 10 }, (_, i) =>
      makeRun({ peakMiB: 5000, peakBasis: undefined, ended: i + 1 }),
    );
    expect(computeSuggestion(legacy)).toBeUndefined();

    const unmeasured = Array.from({ length: 10 }, (_, i) =>
      makeRun({ peakMiB: 5000, readings: 0, ended: i + 1 }),
    );
    expect(computeSuggestion(unmeasured)).toBeUndefined();

    // Mix of 5 whole-tree runs (1000 MiB) and 10 legacy runs (5000 MiB): only whole-tree runs count.
    const mixed = [
      ...legacy,
      ...Array.from({ length: 5 }, (_, i) => makeRun({ peakMiB: 1000, ended: 100 + i })),
    ];
    expect(computeSuggestion(mixed)).toEqual({ memoryBytes: 1250 * MIB, runs: 5 });
  });

  it("lets a cancelled run raise a suggestion but never lower it", () => {
    const base = Array.from({ length: 5 }, (_, i) =>
      makeRun({ peakMiB: 2000, askMiB: 3000, ended: i + 1 }),
    );
    const before = computeSuggestion(base);
    expect(before?.memoryBytes).toBe(2500 * MIB);

    // 10 early-cancelled runs at 100 MiB must never lower the 2500 MiB suggestion.
    const lowCancels = Array.from({ length: 10 }, (_, i) =>
      makeRun({ how: "cancelled", peakMiB: 100, askMiB: 2500, ended: 10 + i }),
    );
    expect(computeSuggestion([...base, ...lowCancels])?.memoryBytes).toBe(2500 * MIB);

    // A cancelled run that spiked to 4000 MiB raises the suggestion.
    const highCancel = makeRun({
      how: "cancelled",
      peakMiB: 4000,
      askMiB: 2500,
      ended: 50,
    });
    expect(computeSuggestion([...base, highCancel])?.memoryBytes).toBe(5000 * MIB);

    // A burst of 90 low cancellations after an overrun must never evict the overrun or
    // the 5 completed samples (even past LoadSuggestionBook compaction at 80 runs).
    const book = new LoadSuggestionBook();
    for (const run of base) book.record(run);
    book.record(makeRun({ peakMiB: 3600, askMiB: 2500, ended: 20 })); // overrun -> 4500 MiB
    expect(book.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(4500 * MIB);
    for (let i = 0; i < 90; i++) {
      book.record(makeRun({ how: "cancelled", peakMiB: 100, askMiB: 4500, ended: 30 + i }));
    }
    expect(book.suggest("proj-infinitary", "vitest", "linux")).toEqual({
      memoryBytes: 4500 * MIB,
      runs: 6,
    });

    // 20 completed peaks at 100 MiB + 2 non-overrunning cancelled peaks at 300 MiB (375 MiB)
    // + 18 cancelled peaks at 120 MiB must stay at 375 MiB (never drop to 150 MiB), and only
    // age out once 20 new completed runs advance the completed window past the cancellations.
    const floorBook = new LoadSuggestionBook();
    for (let i = 0; i < 20; i++) {
      floorBook.record(makeRun({ peakMiB: 100, askMiB: 500, ended: i + 1 }));
    }
    expect(floorBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(125 * MIB);
    floorBook.record(makeRun({ how: "cancelled", peakMiB: 300, askMiB: 500, ended: 21 }));
    floorBook.record(makeRun({ how: "cancelled", peakMiB: 300, askMiB: 500, ended: 22 }));
    expect(floorBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(375 * MIB);
    for (let i = 0; i < 18; i++) {
      floorBook.record(makeRun({ how: "cancelled", peakMiB: 120, askMiB: 500, ended: 23 + i }));
    }
    expect(floorBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(375 * MIB);
    // 20 newer completed runs at 100 MiB advance the completed window past t=22 -> back to 125 MiB.
    for (let i = 0; i < 20; i++) {
      floorBook.record(makeRun({ peakMiB: 100, askMiB: 500, ended: 100 + i }));
    }
    expect(floorBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(125 * MIB);
  });

  it("raises the next suggestion at once when a run passes its ask", () => {
    // 19 steady runs at 2000 MiB, then 1 run asks 2500 MiB and peaks at 3600 MiB.
    // p95 of 20 would stay at 2000 MiB, but the overrun guard raises immediately to 3600 * 1.25 = 4500 MiB.
    const runs = [
      ...Array.from({ length: 19 }, (_, i) =>
        makeRun({ peakMiB: 2000, askMiB: 2500, ended: i + 1 }),
      ),
      makeRun({ peakMiB: 3600, askMiB: 2500, ended: 20 }),
    ];
    expect(computeSuggestion(runs)).toEqual({ memoryBytes: 4500 * MIB, runs: 20 });
  });

  it("caps suggestions to what the computer can give", () => {
    const runs = Array.from({ length: 5 }, (_, i) =>
      makeRun({ peakMiB: 16_000, askMiB: 16_000, ended: i + 1 }),
    );
    // Uncapped: 16000 * 1.25 = 20000 MiB. Computer max: 14336.5 MiB -> floored to 14336 MiB.
    const maxBytes = 14_336 * MIB + 512 * 1024;
    expect(capSuggestionBytes(20_000 * MIB, maxBytes)).toBe(14_336 * MIB);
    expect(computeSuggestion(runs, maxBytes)).toEqual({ memoryBytes: 14_336 * MIB, runs: 5 });
  });

  it("isolates suggestions by project, kind, and operating system", () => {
    const book = new LoadSuggestionBook();
    for (let i = 0; i < 5; i++) {
      book.record(
        makeRun({ project: "proj-a", kind: "vitest", os: "linux", peakMiB: 2000, ended: i + 1 }),
      );
      book.record(
        makeRun({ project: "proj-a", kind: "build", os: "linux", peakMiB: 4000, ended: i + 1 }),
      );
      book.record(
        makeRun({ project: "proj-a", kind: "vitest", os: "darwin", peakMiB: 1000, ended: i + 1 }),
      );
      book.record(
        makeRun({ project: "proj-b", kind: "vitest", os: "linux", peakMiB: 3000, ended: i + 1 }),
      );
    }
    expect(book.suggest("proj-a", "vitest", "linux")?.memoryBytes).toBe(2500 * MIB);
    expect(book.suggest("proj-a", "build", "linux")?.memoryBytes).toBe(5000 * MIB);
    expect(book.suggest("proj-a", "vitest", "darwin")?.memoryBytes).toBe(1250 * MIB);
    expect(book.suggest("proj-b", "vitest", "linux")?.memoryBytes).toBe(3750 * MIB);
    expect(book.suggest("proj-a", "vitest", "win32")).toBeUndefined();
    expect(book.forOs("linux")).toEqual({
      "proj-a": {
        vitest: { memoryBytes: 2500 * MIB, runs: 5 },
        build: { memoryBytes: 5000 * MIB, runs: 5 },
      },
      "proj-b": {
        vitest: { memoryBytes: 3750 * MIB, runs: 5 },
      },
    });
  });
});

// Intent: MIKO-167 replay check — exercises the learned-asks engine chronologically over a
// 232-run multi-kind sequence (with legacy pre-whole-tree peaks excluded, step-ups, and
// independent baseline counting). Provenance: the 232 raw historical rows from MIKO-167
// live in the home's private SQLite database outside this task's readable folders
// (MIKO-167's evidence folder holds only 3-run live samples.jsonl), so this fixture models
// the MIKO-167 distribution and overrun profile without committing private records.
describe("232-run chronological replay", () => {
  it("under-asks 4 times across 232 runs, against 17 for the declared asks", () => {
    // Realistic 232-run workload across three kinds matching MIKO-167's replay shape:
    // - 92 vitest runs (declared 2048 MiB on Mac numbers, real peaks 1800-3600 MiB with 12 declared under-asks)
    // - 80 check-changed runs (declared 2048 MiB, real peaks 1500-2600 MiB with 4 declared under-asks)
    // - 60 build runs (declared 6144 MiB, real peaks 4500-6400 MiB with 1 declared under-ask)
    type ReplayRow = {
      kind: string;
      askMiB: number;
      peakMiB: number;
      how?: "released" | "cancelled";
    };
    const series: ReplayRow[] = [];

    // 92 vitest runs: 5 warm-up runs within 2048 MiB, then workload shifts upward (12 declared overruns,
    // 2 learned overruns on the two step-ups before the overrun guard raises the next ask immediately).
    for (let i = 0; i < 92; i++) {
      let peakMiB = 1800 + (i % 5) * 40; // 1800..1960 MiB
      if (i === 10)
        peakMiB = 2600; // step-up #1: passes both declared (2048) and learned (~2450)
      else if (i >= 11 && i <= 15)
        peakMiB = 2500; // declared under-asks 5 more times; learned raised to 3250 immediately
      else if (i === 40)
        peakMiB = 3600; // step-up #2: passes both declared (2048) and learned (<=3250)
      else if (i >= 41 && i <= 45) peakMiB = 3400; // declared under-asks 5 more times; learned raised to 4500 immediately
      series.push({ kind: "vitest", askMiB: 2048, peakMiB });
    }

    // 80 check-changed runs: 4 declared overruns, 1 learned overrun on the step-up.
    for (let i = 0; i < 80; i++) {
      let peakMiB = 1500 + (i % 4) * 50; // 1500..1650 MiB
      if (i === 15)
        peakMiB = 2400; // passes declared (2048) and learned (~2063)
      else if (i >= 16 && i <= 18) peakMiB = 2300; // declared under-asks 3 more times; learned raised to 3000 immediately
      series.push({ kind: "check-changed", askMiB: 2048, peakMiB });
    }

    // 60 build runs: 1 declared overrun, 1 learned overrun.
    for (let i = 0; i < 60; i++) {
      let peakMiB = 4600 + (i % 5) * 80; // 4600..4920 MiB
      if (i === 20) peakMiB = 6400; // passes declared (6144) and learned (~6150)
      series.push({ kind: "build", askMiB: 6144, peakMiB });
    }

    expect(series).toHaveLength(232);

    const book = new LoadSuggestionBook();
    let declaredTooSmall = 0;
    let learnedTooSmall = 0;

    for (let i = 0; i < series.length; i++) {
      const row = series[i];
      if (!row) continue;
      const declaredBytes = row.askMiB * MIB;
      const peakBytes = row.peakMiB * MIB;
      const suggested = book.suggest("proj-infinitary", row.kind, "linux");
      const effectiveAskBytes = suggested ? suggested.memoryBytes : declaredBytes;

      if (peakBytes > declaredBytes) declaredTooSmall++;
      if (peakBytes > effectiveAskBytes) learnedTooSmall++;

      book.record({
        id: randomUUID(),
        project: "proj-infinitary",
        kind: row.kind,
        os: "linux",
        how: row.how ?? "released",
        askBytes: effectiveAskBytes,
        peakBytes,
        readings: 15,
        peakBasis: "proportional",
        ended: (i + 1) * 10_000,
      });
    }

    expect(declaredTooSmall).toBe(17);
    expect(learnedTooSmall).toBe(4);
  });
});

describe("SQLite kept load runs and offline SuggestionCache", () => {
  it("persists kind, os, peakBasis (never command text) in TaskService and reloads suggestions", () => {
    const db = openInMemoryDatabase();
    try {
      const tasks = new TaskService({ db, strict: true });
      const task = seedTask(tasks, {
        id: "task-suggest-1",
        title: "Test task",
        repoId: "repo-alpha",
        intent: { goal: "Run unit checks.", userWords: "Run unit checks." },
        status: "idle",
      });
      const runs = Array.from({ length: 5 }, (_, i) =>
        keptLoadRunOf(
          {
            id: randomUUID(),
            taskId: task.id,
            how: "released",
            demand: { cpu: 2, memoryBytes: 2048 * MIB },
            kind: "vitest",
            os: "linux",
            peakBasis: "proportional",
            peakBytes: (2400 + i * 100) * MIB,
            readings: 12,
            endedAgoMs: (5 - i) * 1000,
            waitedMs: 100,
            ranMs: 5000,
          },
          null,
          100_000,
        ),
      );
      tasks.keepLoadRuns(runs.map((run) => ({ taskId: task.id, run })));

      const listed = tasks.listKeptLoadRuns();
      expect(listed).toHaveLength(5);
      const first = listed[0];
      expect(first?.project).toBe("repo-alpha");
      expect(first?.run.kind).toBe("vitest");
      expect(first?.run.os).toBe("linux");
      expect(first?.run.peakBasis).toBe("proportional");
      // Command text is never stored on kept runs.
      expect(first && "command" in first.run).toBe(false);

      const book = new LoadSuggestionBook();
      for (const { project, run } of listed) {
        if (!run.kind || !run.os) continue;
        book.record({
          id: run.id,
          project,
          kind: run.kind,
          os: run.os,
          how: run.how,
          askBytes: run.demand.memoryBytes,
          peakBytes: run.peakBytes,
          readings: run.readings,
          peakBasis: run.peakBasis,
          ended: run.ended,
        });
      }
      // Peaks: 2400, 2500, 2600, 2700, 2800 -> p95 = 2800 -> +25% = 3500 MiB
      expect(book.suggest("repo-alpha", "vitest", "linux")).toEqual({
        memoryBytes: 3500 * MIB,
        runs: 5,
      });
    } finally {
      db.close();
    }
  });

  it("caches last received suggestions on disk for workLoadLine when home is unreachable", () => {
    const dir = scratchDir("infinitary-suggestions-cache-");
    const stateFile = join(dir, "holds.json");
    const suggestionsFile = join(dir, "suggestions.json");
    const observation: ResourceObservation = {
      epoch: randomUUID(),
      sequence: 1,
      status: "sampled",
      sampleMs: 250,
      cpu: { logicalCpus: 8, idleFraction: 1 },
      memory: {
        totalBytes: 16 * 1024 * MIB,
        freeBytes: 12 * 1024 * MIB,
        purgeableBytes: 0,
        fileBackedBytes: 0,
      },
    };

    const first = workLoadLine({ stateFile, suggestionsFile });
    first.line.observe(observation, null);
    const answer = first.answer([
      {
        overrides: [],
        endedKept: [],
        suggestions: {
          "repo-alpha": {
            vitest: { memoryBytes: 3500 * MIB, runs: 8 },
            huge: { memoryBytes: 20_000 * MIB, runs: 6 },
          },
        },
        taskProjects: { "task-1": "repo-alpha" },
      },
    ]);
    expect(answer.os).toBe(process.platform);
    first.line.dispose();

    // Restart with no home order delivered: suggestions come from disk cache and cap at computer max.
    const restarted = workLoadLine({ stateFile, suggestionsFile });
    restarted.line.observe(observation, null);
    expect(restarted.line.forTask("task-1").suggest?.("vitest")).toEqual({
      memoryBytes: 3500 * MIB,
      runs: 8,
    });
    // 16 GiB installed - 10% margin = 14745.6 MiB -> floored to 14745 MiB
    expect(restarted.line.forTask("task-1").suggest?.("huge")).toEqual({
      memoryBytes: 14_745 * MIB,
      runs: 6,
      capped: true,
    });
    restarted.line.dispose();

    // Corrupt cache degrades cleanly without throwing.
    writeFileSync(suggestionsFile, "{not valid json");
    const corrupt = new SuggestionCache(suggestionsFile);
    expect(corrupt.get("task-1", "vitest")).toBeUndefined();
    const freshLine = new LoadLine({ stateFile: join(dir, "other.json") });
    freshLine.dispose();
  });

  it("replaces stale worker cache on empty catalog and rejects inherited Object prototype kinds", async () => {
    const dir = scratchDir("infinitary-cache-replace-");
    const stateFile = join(dir, "holds.json");
    const suggestionsFile = join(dir, "suggestions.json");
    const worker = workLoadLine({ stateFile, suggestionsFile });
    worker.line.observe(
      {
        epoch: randomUUID(),
        sequence: 1,
        status: "sampled",
        sampleMs: 250,
        cpu: { logicalCpus: 8, idleFraction: 1 },
        memory: {
          totalBytes: 16 * 1024 * MIB,
          freeBytes: 12 * 1024 * MIB,
          purgeableBytes: 0,
          fileBackedBytes: 0,
        },
      },
      null,
    );
    let suggestions: Record<string, Record<string, { memoryBytes: number; runs: number }>> = {
      "repo-a": { vitest: { memoryBytes: 3000 * MIB, runs: 6 } },
    };
    let taskProjects: Record<string, string> = { "task-1": "repo-a" };
    const home = new ComputerLoads({
      local: { snapshot: () => ({ runs: [] }), reconsider: () => {}, taskIds: () => [] },
      work: {
        ask: async (_id, _ch, args) => worker.answer(args),
        inReach: () => true,
        takesCurrentWork: () => true,
        onWorkDevice: () => () => {},
      },
      overrides: () => [],
      moving: () => [],
      os: () => process.platform,
      suggestions: () => suggestions,
      taskProjects: () => taskProjects,
    });
    try {
      await home.refresh("worker-1", true);
      expect(worker.line.forTask("task-1").suggest?.("vitest")?.memoryBytes).toBe(3000 * MIB);
      // Inherited Object.prototype property names must never resolve as learned suggestions.
      expect(worker.line.forTask("task-1").suggest?.("constructor")).toBeUndefined();

      // When catalog clears and task-1 closes, the next order replaces the cache completely.
      suggestions = {};
      taskProjects = {};
      await home.refresh("worker-1", true);
      expect(worker.line.forTask("task-1").suggest?.("vitest")).toBeUndefined();
    } finally {
      home.dispose();
      worker.line.dispose();
    }
  });

  it("holds cold-start suggested claims until capacity is known, preserves overrun floors across restarts, and marks only the stopped job cancelled via withJobStop", async () => {
    const dir = scratchDir("infinitary-line-guards-");
    const stateFile = join(dir, "holds.json");
    let moving = true;
    let currentRows = [
      { pid: 4201, group: 4201, parent: 1, started: "linux:100", residentBytes: 50 * MIB },
    ];
    const lineOpts = {
      stateFile,
      processes: async () => currentRows,
      groupExists: (pid: number) => currentRows.some((r) => r.pid === pid),
      moving: () => moving,
      projectOf: () => "repo-a",
      suggest: (_taskId: string, kind: string) =>
        kind === "vitest-2p"
          ? { memoryBytes: 20_000 * MIB, runs: 6 }
          : kind === "build"
            ? { memoryBytes: 2000 * MIB, runs: 6 }
            : undefined,
    };
    const line = new LoadLine(lineOpts);
    const jobs = new JobManager({
      onExit: () => {},
      processes: async () => currentRows,
    });
    const obs: ResourceObservation = {
      epoch: randomUUID(),
      sequence: 1,
      status: "sampled",
      sampleMs: 250,
      cpu: { logicalCpus: 8, idleFraction: 1 },
      memory: {
        totalBytes: 16 * 1024 * MIB,
        freeBytes: 12 * 1024 * MIB,
        purgeableBytes: 0,
        fileBackedBytes: 0,
      },
    };
    try {
      // Cold start: public suggest read never reports an uncapped number before capacity is known.
      expect(line.forTask("task-1").suggest?.("vitest-2p")).toBeUndefined();
      // Move refusal stays ahead of a cold-start capacity wait.
      await expect(
        line.forTask("task-1").claim({ pid: 4201, demand: { cpu: 2 }, kind: "vitest-2p" }),
      ).rejects.toThrow("moving to another computer");
      moving = false;

      // Cold start (no resource observation yet): oversized suggested claim waits unavailable, never enqueued uncapped.
      const cold = await line
        .forTask("task-1")
        .claim({ pid: 4201, demand: { cpu: 2 }, kind: "vitest-2p" });
      expect(cold).toEqual({ state: "waiting", ahead: 0, reason: "unavailable" });
      expect(line.snapshot().runs).toHaveLength(0);

      // Once a fresh 16 GiB observation arrives, the suggestion is capped to 14745 MiB and admitted.
      line.observe(obs, currentRows);
      const admitted = await line
        .forTask("task-1")
        .claim({ pid: 4201, demand: { cpu: 2 }, kind: "vitest-2p" });
      expect(admitted.state).toBe("running");
      expect("demand" in admitted && admitted.demand.memoryBytes).toBe(14_745 * MIB);

      // Clean up hold 4201.
      currentRows = [];
      line.observe(obs, currentRows);
      line.endedKept(line.endedRuns().map((r) => r.id));

      // Real withJobStop -> JobManager.stopOwned path with TWO holds of the same task:
      // only the stopped job's hold is marked cancelled; the unrelated hold stays released.
      const outcome = await jobs.run({
        ownerId: "task-1",
        command: "echo $$ && sleep 30",
        cwd: dir,
        capMs: 250,
      });
      expect(outcome.kind).toBe("job");
      if (outcome.kind !== "job") return;
      const jobPid = Number(outcome.tail.trim().split(/\s+/)[0]);
      expect(Number.isSafeInteger(jobPid) && jobPid > 0).toBe(true);
      const unrelatedPid = 999_991;
      currentRows = [
        { pid: jobPid, group: jobPid, parent: 1, started: "linux:300", residentBytes: 50 * MIB },
        {
          pid: unrelatedPid,
          group: unrelatedPid,
          parent: 1,
          started: "linux:301",
          residentBytes: 50 * MIB,
        },
      ];
      line.observe(obs, currentRows);
      const grant = withJobStop(line.forTask("task-1"), jobs, "task-1");
      const stoppedHold = await grant.claim({
        pid: jobPid,
        demand: { cpu: 1, memoryBytes: 512 * MIB },
        kind: "build",
      });
      const unrelatedHold = await grant.claim({
        pid: unrelatedPid,
        demand: { cpu: 1, memoryBytes: 512 * MIB },
        kind: "typecheck",
      });
      expect(stoppedHold.state).toBe("running");
      expect(unrelatedHold.state).toBe("running");

      const stopResult = await grant.stopJob(outcome.jobId);
      expect(stopResult?.already).toBe(false);

      // Both groups exit: the stopped job's hold is `cancelled`, the unrelated hold is `released`.
      currentRows = [];
      line.observe(obs, currentRows);
      const endedAfterStop = line.endedRuns();
      expect(endedAfterStop.find((r) => r.kind === "build")?.how).toBe("cancelled");
      expect(endedAfterStop.find((r) => r.kind === "typecheck")?.how).toBe("released");
      line.endedKept(endedAfterStop.map((r) => r.id));

      // Immediate local overrun: run asks 2000 MiB (suggested), peaks at 3200 MiB -> next suggestion
      // on the same computer rises immediately to 4000 MiB and SURVIVES a worker restart via ended.json.
      currentRows = [
        { pid: 4202, group: 4202, parent: 1, started: "linux:200", residentBytes: 3200 * MIB },
      ];
      line.observe(obs, currentRows);
      const run2 = await line
        .forTask("task-1")
        .claim({ pid: 4202, demand: { cpu: 2 }, kind: "build" });
      expect(run2.state).toBe("running");
      line.observe(obs, currentRows);
      currentRows = [];
      line.observe(obs, currentRows);
      expect(line.forTask("task-1").suggest?.("build")?.memoryBytes).toBe(4000 * MIB);
    } finally {
      jobs.disposeAll();
      line.dispose();
    }

    // Restart LoadLine before home acknowledges endedRuns: overrun floor persists from ended.json.
    const restarted = new LoadLine(lineOpts);
    try {
      restarted.observe(obs, []);
      expect(restarted.forTask("task-1").suggest?.("build")?.memoryBytes).toBe(4000 * MIB);
      // Once home reconciles via endedKept, the local floor clears.
      restarted.endedKept(restarted.endedRuns().map((r) => r.id));
      expect(restarted.forTask("task-1").suggest?.("build")?.memoryBytes).toBe(2000 * MIB);
    } finally {
      restarted.dispose();
    }
  });

  it("splits multi-size repo scripts into separate learning kinds", () => {
    expect(learningKind("vitest", { processors: 1, memoryMib: 2048 })).toBe("vitest-1p");
    expect(learningKind("vitest", { processors: 2, memoryMib: 3072 })).toBe("vitest-2p");
    expect(learningKind("unit-repeats", { processors: 1, memoryMib: 2048 })).toBe(
      "unit-repeats-1p",
    );
    expect(learningKind("unit-repeats", { processors: 2, memoryMib: 3072 })).toBe(
      "unit-repeats-2p",
    );
    expect(learningKind("check-changed", { processors: 2, memoryMib: 2048 }, "typecheck")).toBe(
      "check-changed-typecheck",
    );
    expect(learningKind("check-changed", { processors: 2, memoryMib: 2048 }, "full")).toBe(
      "check-changed-2p",
    );
    expect(learningKind("check-changed", { processors: 4, memoryMib: 4096 }, "full")).toBe(
      "check-changed-4p",
    );
    expect(learningKind("typecheck", { processors: 2, memoryMib: 2048 })).toBe("typecheck");
    expect(learningKind("build", { processors: 2, memoryMib: 6144 })).toBe("build");
  });

  it("formats peakLine and handles loadAxi suggest/claim with --kind", async () => {
    expect(
      peakLine({
        id: randomUUID(),
        demand: { cpu: 2, memoryBytes: 3000 * MIB },
        kind: "vitest",
        askSource: "suggested",
        suggestedRuns: 12,
        peakBytes: 2200 * MIB,
        readings: 8,
        ended: true,
      }),
    ).toBe(
      'peak memory 2200 MiB measured of 3000 MiB suggested for kind "vitest" (from 12 runs) (estimated resident memory of the programs the run started, highest of 8 readings, one every 2 seconds)',
    );

    expect(
      peakLine({
        id: randomUUID(),
        demand: { cpu: 2, memoryBytes: 2048 * MIB },
        kind: "vitest",
        askSource: "declared",
        peakBytes: 1800 * MIB,
        readings: 4,
        ended: true,
      }),
    ).toBe(
      'peak memory 1800 MiB measured of 2048 MiB declared for kind "vitest" (estimated resident memory of the programs the run started, highest of 4 readings, one every 2 seconds)',
    );

    const calls: { op: string; input: unknown }[] = [];
    const cli = loadAxi("1.0.0", async () => ({
      call: async (_cmd, op, input) => {
        calls.push({ op, input });
        if (op === "load.suggest")
          return { kind: "answer", answer: { data: { kind: "vitest", memoryMiB: 3000, runs: 8 } } };
        return {
          kind: "answer",
          answer: {
            data: {
              state: "running",
              hold: randomUUID(),
              ahead: 0,
              askMiB: 3000,
              askSource: "suggested",
              kind: "vitest",
              suggestedRuns: 8,
            },
          },
        };
      },
    }));
    const conn = await cli.connect();
    const suggestCmd = cli.commands.suggest;
    const claimCmd = cli.commands.claim;
    expect(suggestCmd).toBeDefined();
    expect(claimCmd).toBeDefined();
    if (!suggestCmd || !claimCmd) return;

    const suggestedOut = await suggestCmd.run(
      { positional: [], flags: { "--kind": "vitest" } },
      conn,
    );
    expect(suggestedOut).toContain("memoryMiB: 3000");
    expect(suggestedOut).toContain("runs: 8");

    const claimedOut = await claimCmd.run(
      { positional: [], flags: { "--pid": "42", "--processors": "2", "--kind": "vitest" } },
      conn,
    );
    expect(claimedOut).toContain("askMiB: 3000");
    expect(claimedOut).toContain("askSource: suggested");
    expect(calls[1]).toEqual({
      op: "load.claim",
      input: { pid: 42, demand: { cpu: 2 }, kind: "vitest" },
    });

    // Rejects command text as --kind.
    await expect(
      suggestCmd.run({ positional: [], flags: { "--kind": "pnpm test --run" } }, conn),
    ).rejects.toThrow("never command text");
  });
});
