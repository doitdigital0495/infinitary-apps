import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ResourceObservation } from "@shared/resources";
import { describe, expect, it } from "vitest";
import { buildNeeds, learningKind } from "../../../scripts/heavy-run-place";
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
import { readProcesses } from "./processResources";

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

    // Late completion splitting compacted cancellations with > 2 * SUGGESTION_WINDOW_MAX
    // descending peaks (61 cancellations from 800 MiB down by 4 MiB each): hot state stays
    // bounded, a failed reload leaves the bucket unmutated so resending the same completion
    // succeeds cleanly, and reloadBucket recovers the newly exposed 796 MiB peak (995 MiB floor),
    // matching a fresh restart in chronological kept-event order.
    const splitHistory: SuggestionRun[] = [];
    let failNextReload = false;
    const splitBook = new LoadSuggestionBook((project, kind, os, sinceEndedMs) => {
      if (failNextReload) {
        failNextReload = false;
        throw new Error("transient sqlite busy");
      }
      return splitHistory.filter(
        (r) => r.project === project && r.kind === kind && r.os === os && r.ended >= sinceEndedMs,
      );
    });
    const addSplit = (run: SuggestionRun) => {
      splitHistory.push(run);
      splitBook.record(run);
    };
    for (let i = 0; i < 20; i++) {
      addSplit(makeRun({ peakMiB: 100, askMiB: 1000, ended: 1 + i }));
    }
    for (let i = 0; i < 61; i++) {
      addSplit(makeRun({ how: "cancelled", peakMiB: 800 - i * 4, askMiB: 1000, ended: 21 + i }));
    }
    // 19 late completions at t=22..40, then the 20th at t=41 advances windowStart to t=22
    // (past the 800 MiB peak at t=21), exposing the 796 MiB peak at t=22 (796 * 1.25 = 995 MiB).
    for (let i = 0; i < 19; i++) {
      addSplit(makeRun({ peakMiB: 100, askMiB: 1000, ended: 22 + i }));
    }
    const finalSplitCompletion = makeRun({ peakMiB: 100, askMiB: 1000, ended: 41 });
    splitHistory.push(finalSplitCompletion);
    // First attempt throws during reloadBucket -> bucket must stay unmutated so retry succeeds.
    failNextReload = true;
    expect(() => splitBook.record(finalSplitCompletion)).toThrow("transient sqlite busy");
    // Resending the exact same completion ID succeeds and recovers the 995 MiB floor.
    expect(splitBook.record(finalSplitCompletion)).toBe(true);
    const reloadedBook = new LoadSuggestionBook();
    reloadedBook.seed([...splitHistory].sort((a, b) => a.ended - b.ended));
    expect(splitBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(995 * MIB);
    expect(reloadedBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(995 * MIB);

    // Bootstrap parity when a final completion advances cutoff past earlier descending
    // cancellations: completions at t=1 and t=102..120, 61 cancellations at t=100..160
    // descending from 800 MiB by 4 MiB each, and final completion at t=161 -> both live
    // record() and startup seed() keep the 792 MiB peak at t=102 (990 MiB floor).
    const bootHistory: SuggestionRun[] = [
      makeRun({ peakMiB: 100, askMiB: 1000, ended: 1 }),
      ...Array.from({ length: 19 }, (_, i) =>
        makeRun({ peakMiB: 100, askMiB: 1000, ended: 102 + i }),
      ),
      ...Array.from({ length: 61 }, (_, i) =>
        makeRun({ how: "cancelled", peakMiB: 800 - i * 4, askMiB: 1000, ended: 100 + i }),
      ),
      makeRun({ peakMiB: 100, askMiB: 1000, ended: 161 }),
    ].sort((a, b) => a.ended - b.ended);
    const liveBootBook = new LoadSuggestionBook((project, kind, os, sinceEndedMs) =>
      bootHistory.filter(
        (r) => r.project === project && r.kind === kind && r.os === os && r.ended >= sinceEndedMs,
      ),
    );
    for (const run of bootHistory) liveBootBook.record(run);
    const seededBootBook = new LoadSuggestionBook();
    seededBootBook.seed(bootHistory);
    expect(liveBootBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(990 * MIB);
    expect(seededBootBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(
      990 * MIB,
    );

    // Partial-window backward cutoff moves after startup seed: seed 5 completions at t=100..104
    // and cancellations of 400 MiB at t=70 and 800 MiB at t=50.
    // A first delayed 100 MiB completion at t=60 moves the cutoff 100 -> 60 (reloading t=70 to
    // yield 500 MiB) while retaining the dropped-cancellations flag for unread history < 60.
    // A second delayed 100 MiB completion at t=40 moves the cutoff 60 -> 40 (reloading t=50 to
    // yield 1000 MiB, matching a fresh seed of all rows).
    const backwardHistory: SuggestionRun[] = [
      makeRun({ how: "cancelled", peakMiB: 800, askMiB: 1000, ended: 50 }),
      makeRun({ how: "cancelled", peakMiB: 400, askMiB: 1000, ended: 70 }),
      ...Array.from({ length: 5 }, (_, i) =>
        makeRun({ peakMiB: 100, askMiB: 1000, ended: 100 + i }),
      ),
    ];
    const firstDelayedCompletion = makeRun({ peakMiB: 100, askMiB: 1000, ended: 60 });
    const secondDelayedCompletion = makeRun({ peakMiB: 100, askMiB: 1000, ended: 40 });
    const backwardBook = new LoadSuggestionBook((project, kind, os, sinceEndedMs) =>
      backwardHistory.filter(
        (r) => r.project === project && r.kind === kind && r.os === os && r.ended >= sinceEndedMs,
      ),
    );
    backwardBook.seed(backwardHistory);
    expect(backwardBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(125 * MIB);
    backwardHistory.push(firstDelayedCompletion);
    backwardBook.record(firstDelayedCompletion);
    expect(backwardBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(500 * MIB);
    backwardHistory.push(secondDelayedCompletion);
    backwardBook.record(secondDelayedCompletion);
    expect(backwardBook.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(
      1000 * MIB,
    );
    const freshBackwardSeed = new LoadSuggestionBook();
    freshBackwardSeed.seed(backwardHistory);
    expect(freshBackwardSeed.suggest("proj-infinitary", "vitest", "linux")?.memoryBytes).toBe(
      1000 * MIB,
    );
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

// Intent: MIKO-167 learned-asks chronological adaptation — deterministic synthetic unit test
// verifying that overrun-floor promotion and p95 + 25% tracking reduce under-asks across
// step-ups across multiple kinds. The original MIKO-167 232-run (17 vs 4) historical selection
// was not saved in MIKO-167's report or evidence and remains an explicitly unverified gap.
describe("chronological step-up adaptation", () => {
  it("reduces under-asks across multi-kind step-ups compared to static declared asks", () => {
    type ReplayRow = {
      kind: string;
      askMiB: number;
      peakMiB: number;
      how?: "released" | "cancelled";
    };
    const series: ReplayRow[] = [];

    // Synthetic vitest step-ups: 5 warm-up runs within 2048 MiB, then two workload jumps.
    for (let i = 0; i < 30; i++) {
      let peakMiB = 1800 + (i % 5) * 40;
      if (i === 10) peakMiB = 2600;
      else if (i >= 11 && i <= 15) peakMiB = 2500;
      else if (i === 20) peakMiB = 3600;
      else if (i >= 21 && i <= 25) peakMiB = 3400;
      series.push({ kind: "vitest", askMiB: 2048, peakMiB });
    }

    // Synthetic check-changed step-up.
    for (let i = 0; i < 20; i++) {
      let peakMiB = 1500 + (i % 4) * 50;
      if (i === 10) peakMiB = 2400;
      else if (i >= 11 && i <= 13) peakMiB = 2300;
      series.push({ kind: "check-changed", askMiB: 2048, peakMiB });
    }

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

    expect(declaredTooSmall).toBe(16);
    expect(learnedTooSmall).toBe(3);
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

      // Real withJobStop -> JobManager.stopOwned path with a REAL detached descendant process
      // group started by this test (never an invented PID) and a REAL unrelated process of the
      // same task: only the descendant hold is marked cancelled, while the unrelated hold stays released.
      const childScript = join(dir, "own-group-child.cjs");
      writeFileSync(
        childScript,
        `const fs = require("node:fs");
const stopFile = process.argv[2];
setInterval(() => { if (fs.existsSync(stopFile)) process.exit(0); }, 30);
setTimeout(() => process.exit(0), 15000);
`,
      );
      const parentScript = join(dir, "own-group-parent.cjs");
      writeFileSync(
        parentScript,
        `const fs = require("node:fs");
const cp = require("node:child_process");
const child = cp.spawn(process.execPath, [${JSON.stringify(childScript)}, process.argv[3]], {
  detached: true,
  stdio: "ignore",
});
fs.writeFileSync(process.argv[2], String(child.pid));
child.on("exit", () => process.exit(0));
`,
      );
      const ownGroup = (pidFile: string, stopFile: string) =>
        `"${process.execPath}" "${parentScript}" "${pidFile}" "${stopFile}"`;
      const readPid = async (pidFile: string): Promise<number> => {
        for (let i = 0; i < 60; i++) {
          if (existsSync(pidFile)) {
            const parsed = Number(readFileSync(pidFile, "utf8").trim());
            if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
          }
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error(`Timed out waiting for pid file ${pidFile}`);
      };
      const realJobs = new JobManager({ onExit: () => {} });
      const realLine = new LoadLine({
        stateFile: join(dir, "real-stop-holds.json"),
      });
      const stopFile = join(dir, "descendant.stop");
      const unrelatedStopFile = join(dir, "unrelated.stop");
      try {
        const pidFile = join(dir, "descendant.pid");
        const unrelatedPidFile = join(dir, "unrelated.pid");
        const outcome = await realJobs.run({
          ownerId: "task-1",
          command: ownGroup(pidFile, stopFile),
          cwd: dir,
          background: true,
        });
        const unrelatedOutcome = await realJobs.run({
          ownerId: "task-1",
          command: ownGroup(unrelatedPidFile, unrelatedStopFile),
          cwd: dir,
          background: true,
        });
        expect(outcome.kind).toBe("job");
        expect(unrelatedOutcome.kind).toBe("job");
        if (outcome.kind !== "job" || unrelatedOutcome.kind !== "job") return;
        const descendantPid = await readPid(pidFile);
        const unrelatedPid = await readPid(unrelatedPidFile);

        const liveRows = await readProcesses();
        expect(liveRows).not.toBeNull();
        realLine.observe(obs, liveRows);
        const grant = withJobStop(realLine.forTask("task-1"), realJobs, "task-1");
        const stoppedHold = await grant.claim({
          pid: descendantPid,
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

        // Wait for a readable table confirming the stopped job's descendant exited.
        let afterStopRows = await readProcesses();
        for (let i = 0; i < 40; i++) {
          if (
            afterStopRows !== null &&
            !afterStopRows.some((r) => r.pid === descendantPid && !r.exited)
          ) {
            break;
          }
          await new Promise((r) => setTimeout(r, 50));
          afterStopRows = await readProcesses();
        }
        expect(afterStopRows).not.toBeNull();
        realLine.observe(obs, afterStopRows);
        expect(realLine.endedRuns().find((r) => r.kind === "build")?.how).toBe("cancelled");

        // End the unrelated child cleanly via its stop-file (no saved-PID signal): leaves as `released`.
        writeFileSync(unrelatedStopFile, "stop");
        let afterUnrelatedRows = await readProcesses();
        for (let i = 0; i < 40; i++) {
          if (
            afterUnrelatedRows !== null &&
            !afterUnrelatedRows.some((r) => r.pid === unrelatedPid && !r.exited)
          ) {
            break;
          }
          await new Promise((r) => setTimeout(r, 50));
          afterUnrelatedRows = await readProcesses();
        }
        expect(afterUnrelatedRows).not.toBeNull();
        realLine.observe(obs, afterUnrelatedRows);
        expect(realLine.endedRuns().find((r) => r.kind === "typecheck")?.how).toBe("released");

        // Controlled Windows-style ancestry driven through the ONE shared production entry point
        // `withJobStop` (used by both homeCrew.ts and helper/conversations.ts); because platform
        // is win32, stopOwned never sends POSIX signals to controlled descendant PIDs.
        const winDescPid = 601_001;
        const winOtherPid = 601_002;
        let winRows:
          | {
              pid: number;
              group: number;
              parent: number;
              started: string;
              residentBytes: number;
            }[]
          | null = [];
        const winJobs = new JobManager({
          onExit: () => {},
          platform: "win32",
          windowsBash: () => "/bin/bash",
          processes: async () => winRows,
        });
        const winLine = new LoadLine({
          stateFile: join(dir, "win-home-holds.json"),
          processes: async () => winRows,
          groupExists: (pid) => (winRows ?? []).some((r) => r.pid === pid),
        });
        try {
          const winOutcome = await winJobs.run({
            ownerId: "task-win",
            command: "echo $$ && sleep 30",
            cwd: dir,
            capMs: 250,
          });
          expect(winOutcome.kind).toBe("job");
          const winGrant = withJobStop(winLine.forTask("task-win"), winJobs, "task-win");
          if (winOutcome.kind === "job") {
            const winShellPid = Number(winOutcome.tail.trim().split(/\s+/)[0]);
            expect(Number.isSafeInteger(winShellPid) && winShellPid > 0).toBe(true);
            winRows = [
              {
                pid: winShellPid,
                group: winShellPid,
                parent: 1,
                started: "win:shell",
                residentBytes: 10 * MIB,
              },
              {
                pid: winDescPid,
                group: winDescPid,
                parent: winShellPid,
                started: "win:desc",
                residentBytes: 50 * MIB,
              },
              {
                pid: winOtherPid,
                group: winOtherPid,
                parent: 1,
                started: "win:other",
                residentBytes: 50 * MIB,
              },
            ];
            winLine.observe(obs, winRows);
            await winGrant.claim({
              pid: winDescPid,
              demand: { cpu: 1, memoryBytes: 512 * MIB },
              kind: "build",
            });
            await winGrant.claim({
              pid: winOtherPid,
              demand: { cpu: 1, memoryBytes: 512 * MIB },
              kind: "typecheck",
            });
            // Drive the actual production `withJobStop.stopJob` entry point (no test callback).
            await winGrant.stopJob(winOutcome.jobId);
            winRows = [];
            winLine.observe(obs, winRows);
            expect(winLine.endedRuns().find((r) => r.kind === "build")?.how).toBe("cancelled");
            expect(winLine.endedRuns().find((r) => r.kind === "typecheck")?.how).toBe("released");
          }

          // Unreadable Windows process table through `withJobStop.stopJob` must NOT cancel an unrelated hold.
          winRows = [
            {
              pid: winOtherPid,
              group: winOtherPid,
              parent: 1,
              started: "win:other2",
              residentBytes: 50 * MIB,
            },
          ];
          winLine.observe(obs, winRows);
          await winGrant.claim({
            pid: winOtherPid,
            demand: { cpu: 1, memoryBytes: 512 * MIB },
            kind: "vitest-1p",
          });
          const unreadOutcome = await winJobs.run({
            ownerId: "task-win",
            command: "sleep 30",
            cwd: dir,
            background: true,
          });
          expect(unreadOutcome.kind).toBe("job");
          if (unreadOutcome.kind === "job") {
            winRows = null;
            await winGrant.stopJob(unreadOutcome.jobId);
            winRows = [];
            winLine.observe(obs, winRows);
            expect(winLine.endedRuns().find((r) => r.kind === "vitest-1p")?.how).toBe("released");
          }
        } finally {
          winJobs.disposeAll();
          winLine.dispose();
        }
      } finally {
        // Stop-files exit any still-living detached children cleanly without signalling saved PIDs.
        writeFileSync(stopFile, "stop");
        writeFileSync(unrelatedStopFile, "stop");
        realJobs.disposeAll();
        realLine.dispose();
      }

      // Reused PID with a different birth stamp must NOT inherit a departed wrapper's learned ask,
      // even when LoadLine still holds a fresh cached process table — for BOTH a granted hold and
      // a newly admitted uncollected hold.
      let dynamicSuggestion = 1500 * MIB;
      let reuseOverridden = false;
      const reuseLine = new LoadLine({
        stateFile: join(dir, "reuse-holds.json"),
        processes: async () => currentRows,
        groupExists: (pid: number) => currentRows.some((r) => r.pid === pid),
        overridden: () => reuseOverridden,
        suggest: (_taskId, kind) =>
          kind === "build" ? { memoryBytes: dynamicSuggestion, runs: 6 } : undefined,
      });
      try {
        // Case A: Granted running hold whose PID is reused while this.table still caches linux:first.
        currentRows = [
          { pid: 4250, group: 4250, parent: 1, started: "linux:first", residentBytes: 50 * MIB },
        ];
        reuseLine.observe(obs, currentRows);
        const firstRun = await reuseLine
          .forTask("task-1")
          .claim({ pid: 4250, demand: { cpu: 1 }, kind: "build" });
        expect(firstRun.state).toBe("running");
        expect("demand" in firstRun && firstRun.demand.memoryBytes).toBe(1500 * MIB);

        dynamicSuggestion = 3500 * MIB;
        currentRows = [
          { pid: 4250, group: 4250, parent: 1, started: "linux:second", residentBytes: 50 * MIB },
        ];
        const secondRun = await reuseLine
          .forTask("task-1")
          .claim({ pid: 4250, demand: { cpu: 1 }, kind: "build" });
        expect("demand" in secondRun && secondRun.demand.memoryBytes).toBe(3500 * MIB);

        // Case B: Waiting hold newly admitted (uncollected) whose PID is reused while this.table
        // still caches the departed wrapper's birth stamp.
        dynamicSuggestion = 1500 * MIB;
        const tightObs: ResourceObservation = {
          ...obs,
          sequence: 2,
          memory: {
            totalBytes: 16 * 1024 * MIB,
            freeBytes: 500 * MIB,
            purgeableBytes: 0,
            fileBackedBytes: 0,
            memoryPressure: "critical",
          },
        };
        currentRows = [
          {
            pid: 4251,
            group: 4251,
            parent: 1,
            started: "linux:wait-first",
            residentBytes: 50 * MIB,
          },
        ];
        reuseLine.observe(tightObs, currentRows);
        const waitingRun = await reuseLine
          .forTask("task-1")
          .claim({ pid: 4251, demand: { cpu: 1 }, kind: "build" });
        expect(waitingRun.state).toBe("waiting");

        // Fresh room admits pid 4251 (uncollected, since wrapper hasn't polled yet) and caches linux:wait-first.
        reuseLine.observe({ ...obs, sequence: 3 }, currentRows);
        expect(reuseLine.snapshot().runs.find((r) => r.id === waitingRun.id)?.state).toBe(
          "running",
        );

        // Before wrapper collects, PID 4251 is reused with linux:wait-second and suggestion is now 3500 MiB.
        dynamicSuggestion = 3500 * MIB;
        currentRows = [
          {
            pid: 4251,
            group: 4251,
            parent: 1,
            started: "linux:wait-second",
            residentBytes: 50 * MIB,
          },
        ];
        const uncollectedReused = await reuseLine
          .forTask("task-1")
          .claim({ pid: 4251, demand: { cpu: 1 }, kind: "build" });
        expect("demand" in uncollectedReused && uncollectedReused.demand.memoryBytes).toBe(
          3500 * MIB,
        );

        // Case C: Repeated AXI held claim (`hold` passed) on a waiting named hold that transitions
        // waiting -> running inside `claimOnce` (via override) while this.table still caches linux:held-first.
        dynamicSuggestion = 1500 * MIB;
        currentRows = [
          {
            pid: 4252,
            group: 4252,
            parent: 1,
            started: "linux:held-first",
            residentBytes: 50 * MIB,
          },
        ];
        reuseLine.observe({ ...tightObs, sequence: 4 }, currentRows);
        const waitingHeld = await reuseLine
          .forTask("task-1")
          .claim({ pid: 4252, demand: { cpu: 1 }, kind: "build" });
        expect(waitingHeld.state).toBe("waiting");

        reuseOverridden = true;
        dynamicSuggestion = 3500 * MIB;
        currentRows = [
          {
            pid: 4252,
            group: 4252,
            parent: 1,
            started: "linux:held-second",
            residentBytes: 50 * MIB,
          },
        ];
        const heldReused = await reuseLine
          .forTask("task-1")
          .claim({ pid: 4252, demand: { cpu: 1 }, kind: "build" }, { permitted: () => true });
        expect(heldReused.state).toBe("running");
        expect("demand" in heldReused && heldReused.demand.memoryBytes).toBe(3500 * MIB);
      } finally {
        reuseLine.dispose();
      }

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
    expect(learningKind("build", { processors: 2, memoryMib: 5632 })).toBe("build");
    // SCR-853 Fix 3: Linux builds ask 5632 MiB (from 5357 MiB measured peak) instead of Mac-sized 6144 MiB.
    expect(buildNeeds("linux")).toEqual({ processors: 2, memoryMib: 5632 });
    expect(buildNeeds("darwin")).toEqual({ processors: 2, memoryMib: 6144 });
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
