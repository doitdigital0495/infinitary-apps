import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BUILD_NEEDS, takeHeavyRunPlace } from "../../../scripts/heavy-run-place";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AxiChannel, type TaskShell } from "../axi/channel";
import { hostEnv } from "../hostEnv";
import { forkChildProcess } from "../sql/forkChildProcess";
import { openInMemoryDatabase } from "../storage/db";
import { keptLoadRunOf } from "../tasks/keptLoadRuns";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { ComputerLoads, placedProjects } from "./computerLoads";
import { LoadLine, workLoadLine } from "./loadLine";
import { LoadSuggestionBook } from "./loadSuggestions";
import { readProcesses } from "./processResources";

const exec = promisify(execFile);
vi.setConfig({ testTimeout: 60_000 });

const MIB = 1024 ** 2;
const bin = resolve(__dirname, "../../../resources/axi-bin");
const launcher = join(bin, "infinitary-load-axi");
const heavyRunPlaceModule = resolve(__dirname, "../../../scripts/heavy-run-place.ts");

const room: ResourceObservation = {
  epoch: "7e5a0f44-6e0e-4d1c-8f61-5f44c7a9d312",
  sequence: 1,
  status: "sampled",
  sampleMs: 250,
  cpu: { logicalCpus: 10, idleFraction: 1 },
  memory: {
    totalBytes: 24 * 1024 * MIB,
    freeBytes: 20 * 1024 * MIB,
    purgeableBytes: 0,
    fileBackedBytes: 0,
  },
};

let entry: string;
const stops: (() => unknown)[] = [];

beforeAll(async () => {
  entry = await bundleAxiProcess();
}, 60_000);

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

function runWrapper(shell: TaskShell, dir: string, args: string[]) {
  const child = spawn(launcher, args, {
    cwd: dir,
    env: hostEnv(shell.env),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  return {
    stdout: () => stdout,
    stderr: () => stderr,
    ended: once(child, "close").then(([code]) => code as number | null),
  };
}

function startSampler(line: LoadLine) {
  line.observe(room, null);
  let sampling = true;
  const loop = (async () => {
    while (sampling) {
      const rows = await readProcesses();
      if (sampling) line.observe(room, rows);
      await new Promise((r) => setTimeout(r, 200));
    }
  })();
  stops.push(() => {
    sampling = false;
    return loop;
  });
}

// Intent: MIKO-167 part fork-learned-asks — end-to-end native wrapper trains 5 real runs
// through LoadLine -> ComputerLoads -> SQLite TaskService -> LoadSuggestionBook, accepts
// --kind without --memory-mib once learned, syncs through ComputerLoads to a work computer
// for offline/restarted use, and scripts/heavy-run-place.ts uses the granted ask on rerun
// while keeping placeholder holds unnamed.
describe("learned heavy-run asks end-to-end", () => {
  it("trains from 5 real native runs via ComputerLoads and TaskService, then runs 6th without --memory-mib", async () => {
    const dir = scratchDir("infinitary-learned-e2e-");
    const db = openInMemoryDatabase();
    stops.push(() => db.close());
    const tasks = new TaskService({ db, strict: true });
    const task = seedTask(tasks, {
      id: "task-learned-e2e",
      title: "Learned ask task",
      repoId: "repo-learn",
      intent: { goal: "Run learned asks.", userWords: "Run learned asks." },
      status: "idle",
    });

    const book = new LoadSuggestionBook();
    const line = new LoadLine({
      stateFile: join(dir, "holds.json"),
      projectOf: (taskId) => tasks.get(taskId)?.repoId ?? undefined,
      suggest: (taskId, kind) => {
        const repoId = tasks.get(taskId)?.repoId;
        return repoId ? book.suggest(repoId, kind, process.platform) : undefined;
      },
    });
    stops.push(() => line.dispose());
    startSampler(line);

    const loads = new ComputerLoads({
      local: line,
      work: {
        ask: async () => ({ runs: [] }),
        inReach: () => false,
        takesCurrentWork: () => false,
        onWorkDevice: () => () => {},
      },
      overrides: () => [],
      moving: () => [],
      ended: (computerId, runs, at) => {
        const kept = runs.map((run) => ({
          taskId: run.taskId,
          run: keptLoadRunOf(run, computerId, at, process.platform),
        }));
        const settled = tasks.keepLoadRuns(kept);
        for (const { taskId, run } of kept) {
          const project = tasks.get(taskId)?.repoId;
          if (!project || !run.kind || !run.os) continue;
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
        return settled;
      },
    });
    stops.push(() => loads.dispose());

    const channel = await AxiChannel.open({
      spawner: forkChildProcess(entry),
      binDir: bin,
      version: "9.9.9-test",
      keysDir: join(dir, "keys"),
    });
    stops.push(() => channel.close());
    const shell = channel.grant(task.id, { load: line.forTask(task.id) });

    // With < 5 runs, omitting --memory-mib is refused cleanly.
    const refused = runWrapper(shell, dir, [
      "run",
      "--processors",
      "1",
      "--kind",
      "unit-check",
      "--",
      process.execPath,
      "-e",
      "console.log('should-not-run')",
    ]);
    expect(await refused.ended).not.toBe(0);
    expect(refused.stdout()).toBe("");
    expect(refused.stderr()).toContain("fewer than 5 measured runs");

    // Run 5 real native runs with --kind and fallback --memory-mib so whole-tree peaks are
    // measured, kept in SQLite through ComputerLoads.refresh(null), and learned.
    for (let i = 0; i < 5; i++) {
      const training = runWrapper(shell, dir, [
        "run",
        "--processors",
        "1",
        "--memory-mib",
        "1024",
        "--kind",
        "unit-check",
        "--",
        process.execPath,
        "-e",
        "const b=Buffer.alloc(32*1024*1024,7);setTimeout(()=>console.log('train',b[0]),500)",
      ]);
      expect(await training.ended).toBe(0);
      expect(training.stdout()).toBe("train 7\n");
      expect(training.stderr()).toContain('ask: 1024 MiB (declared for kind "unit-check")');
      await loads.refresh(null);
    }

    const rawRows = db
      .prepare("SELECT data_json FROM task_events WHERE ref LIKE 'heavy-run:%'")
      .all() as { data_json: string }[];
    expect(rawRows).toHaveLength(5);
    const observedPeaks: number[] = [];
    for (const raw of rawRows) {
      expect(raw.data_json).not.toContain("Buffer.alloc");
      expect(raw.data_json).not.toContain("train");
      const outer = JSON.parse(raw.data_json) as {
        heavyRun?: {
          kind?: string;
          os?: string;
          peakBasis?: string;
          peakBytes?: number;
        };
      };
      const parsed = outer.heavyRun ?? {};
      expect(parsed.kind).toBe("unit-check");
      expect(parsed.os).toBe(process.platform);
      expect(parsed.peakBasis).toBeDefined();
      expect(typeof parsed.peakBytes).toBe("number");
      if (parsed.peakBytes !== undefined) observedPeaks.push(parsed.peakBytes);
    }

    // Derive the expected 6th ask independently from the 5 observed raw peaks (p95 + 25%, ceil MiB).
    const sortedPeaks = [...observedPeaks].sort((a, b) => a - b);
    const p95Peak =
      sortedPeaks[Math.min(sortedPeaks.length - 1, Math.ceil(sortedPeaks.length * 0.95) - 1)] ?? 0;
    const expectedMiB = Math.ceil((p95Peak * 1.25) / MIB);
    expect(expectedMiB).toBeGreaterThan(0);

    const suggestedOut = await exec(launcher, ["suggest", "--kind", "unit-check"], {
      cwd: dir,
      env: hostEnv(shell.env),
    });
    expect(suggestedOut.stdout).toContain(`memoryMiB: ${expectedMiB}`);
    expect(suggestedOut.stdout).toContain("runs: 5");

    // 6th run omits --memory-mib completely: uses learned suggestion and prints ask/source/peak.
    const sixth = runWrapper(shell, dir, [
      "run",
      "--processors",
      "1",
      "--kind",
      "unit-check",
      "--",
      process.execPath,
      "-e",
      "const b=Buffer.alloc(32*1024*1024,1);setTimeout(()=>console.log('sixth',b[0]),500)",
    ]);
    expect(await sixth.ended).toBe(0);
    expect(sixth.stdout()).toBe("sixth 1\n");
    expect(sixth.stderr()).toContain(
      `ask: ${expectedMiB} MiB (suggested from 5 runs for kind "unit-check")`,
    );
    expect(sixth.stderr()).toMatch(
      new RegExp(
        `peak memory \\d+ MiB measured of ${expectedMiB} MiB suggested for kind "unit-check" \\(from 5 runs\\)`,
      ),
    );
  });

  it("delivers suggestions to a work computer via ComputerLoads and uses cached suggestions offline after restart", async () => {
    const dir = scratchDir("infinitary-learned-offline-");
    const stateFile = join(dir, "holds.json");
    const suggestionsFile = join(dir, "suggestions.json");
    const book = new LoadSuggestionBook();
    for (let i = 0; i < 5; i++) {
      book.record({
        id: `00000000-0000-4000-8000-00000000000${i + 1}`,
        project: "repo-offline",
        kind: "build",
        os: process.platform,
        how: "released",
        askBytes: 6144 * MIB,
        peakBytes: 3360 * MIB, // +25% = 4200 MiB
        readings: 8,
        peakBasis: "proportional",
        ended: (i + 1) * 1000,
      });
    }

    // Step 1: Home delivers suggestions via real ComputerLoads.refresh -> workLoadLine.answer.
    const first = workLoadLine({ stateFile, suggestionsFile });
    first.line.observe(room, null);
    const home = new ComputerLoads({
      local: { snapshot: () => ({ runs: [] }), reconsider: () => {}, taskIds: () => [] },
      work: {
        ask: async (_id, _ch, args) => first.answer(args),
        inReach: () => true,
        takesCurrentWork: () => true,
        onWorkDevice: () => () => {},
      },
      overrides: () => [],
      moving: () => [],
      os: () => process.platform,
      suggestions: (os) => book.forOs(os),
      taskProjects: (computerId) =>
        placedProjects(
          [{ id: "task-offline", deviceId: computerId, repoId: "repo-offline" }],
          computerId,
        ),
    });
    expect(await home.refresh("worker-1", true)).toBe(true);
    home.dispose();
    first.line.dispose();

    // Step 2: Work line restarts with no home contact at all.
    const restarted = workLoadLine({ stateFile, suggestionsFile });
    stops.push(() => restarted.line.dispose());
    startSampler(restarted.line);

    const channel = await AxiChannel.open({
      spawner: forkChildProcess(entry),
      binDir: bin,
      version: "9.9.9-test",
      keysDir: join(dir, "keys"),
    });
    stops.push(() => channel.close());
    const shell = channel.grant("task-offline", { load: restarted.line.forTask("task-offline") });

    const ok = runWrapper(shell, dir, [
      "run",
      "--processors",
      "1",
      "--kind",
      "build",
      "--",
      process.execPath,
      "-e",
      "setTimeout(()=>console.log('offline-ok'),500)",
    ]);
    expect(await ok.ended).toBe(0);
    expect(ok.stdout()).toBe("offline-ok\n");
    expect(ok.stderr()).toContain('ask: 4200 MiB (suggested from 5 runs for kind "build")');
    expect(ok.stderr()).toMatch(
      /peak memory \d+ MiB measured of 4200 MiB suggested for kind "build" \(from 5 runs\)/,
    );

    // Unseen kind without --memory-mib is refused cleanly while offline.
    const unseen = runWrapper(shell, dir, [
      "run",
      "--processors",
      "1",
      "--kind",
      "unseen-offline",
      "--",
      process.execPath,
      "-e",
      "console.log('should-not-run')",
    ]);
    expect(await unseen.ended).not.toBe(0);
    expect(unseen.stdout()).toBe("");
    expect(unseen.stderr()).toContain("fewer than 5 measured runs");

    // After corrupting suggestions.json and restarting, the SAME task and kind ("task-offline", "build")
    // no longer gets the cached 4200 MiB suggestion and succeeds with its explicit 512 MiB fallback.
    restarted.line.dispose();
    writeFileSync(suggestionsFile, "{corrupt json");
    const afterCorrupt = workLoadLine({ stateFile, suggestionsFile });
    stops.push(() => afterCorrupt.line.dispose());
    startSampler(afterCorrupt.line);
    const fallbackShell = channel.grant("task-offline", {
      load: afterCorrupt.line.forTask("task-offline"),
    });
    const fallback = runWrapper(fallbackShell, dir, [
      "run",
      "--processors",
      "1",
      "--memory-mib",
      "512",
      "--kind",
      "build",
      "--",
      process.execPath,
      "-e",
      "setTimeout(()=>console.log('fallback-ok'),500)",
    ]);
    expect(await fallback.ended).toBe(0);
    expect(fallback.stdout()).toBe("fallback-ok\n");
    expect(fallback.stderr()).toContain('ask: 512 MiB (declared for kind "build")');
    expect(fallback.stderr()).toMatch(
      /peak memory \d+ MiB measured of 512 MiB declared for kind "build"/,
    );
  });

  it("scripts/heavy-run-place.ts uses the granted learned ask on rerun, keeps placeholder holds unnamed, and falls back on older launchers", async () => {
    const dir = scratchDir("infinitary-heavy-place-suggest-");
    const line = new LoadLine({
      stateFile: join(dir, "holds.json"),
      suggest: (_taskId, kind) =>
        kind === "build" ? { memoryBytes: 4800 * MIB, runs: 9 } : undefined,
    });
    stops.push(() => line.dispose());
    startSampler(line);

    const channel = await AxiChannel.open({
      spawner: forkChildProcess(entry),
      binDir: bin,
      version: "9.9.9-test",
      keysDir: join(dir, "keys"),
    });
    stops.push(() => channel.close());
    const shell = channel.grant("task-place", { load: line.forTask("task-place") });
    const pinnedEnv = {
      ...hostEnv(shell.env),
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      CI: "",
      BORROWED_PLACE: "",
      INFINITARY_LOAD_HOLD: "",
    };

    // 1. Real `rerun` path (runAsHold): child script re-execs inside the hold, receives the
    //    granted 4800 MiB (instead of fixed Mac 6144 MiB), and the actual LoadLine hold matches 4800 MiB.
    const script = join(dir, "run-build.mjs");
    writeFileSync(
      script,
      `import { takeHeavyRunPlace, thisRun } from ${JSON.stringify(heavyRunPlaceModule)};
const place = await takeHeavyRunPlace("build", { rerun: thisRun() });
console.log(JSON.stringify(place.needs));
place.close();
`,
    );
    const ran = await exec(process.execPath, [script], { cwd: dir, env: pinnedEnv });
    expect(JSON.parse(ran.stdout.trim())).toEqual({ processors: 2, memoryMib: 4800 });
    const endedBuild = line.endedRuns().find((r) => r.kind === "build");
    expect(endedBuild?.demand.memoryBytes).toBe(4800 * MIB);

    // 1b. Cold/unlearned `rerun` against the current line (`typecheck` has no suggestion yet):
    //     falls back to fixed 2048 MiB declared while recording kind "typecheck".
    const coldScript = join(dir, "run-typecheck.mjs");
    writeFileSync(
      coldScript,
      `import { takeHeavyRunPlace, thisRun } from ${JSON.stringify(heavyRunPlaceModule)};
const place = await takeHeavyRunPlace("typecheck", { rerun: thisRun() });
console.log(JSON.stringify(place.needs));
place.close();
`,
    );
    const coldRan = await exec(process.execPath, [coldScript], { cwd: dir, env: pinnedEnv });
    expect(JSON.parse(coldRan.stdout.trim())).toEqual({ processors: 2, memoryMib: 2048 });
    const endedTypecheck = line.endedRuns().find((r) => r.kind === "typecheck");
    expect(endedTypecheck?.demand.memoryBytes).toBe(2048 * MIB);

    // 2. Placeholder hold (`journeys`, no `rerun`): never passes `--kind` (stays unnamed) and keeps fixed 3584 MiB.
    const placeholder = await takeHeavyRunPlace("journeys", {
      env: pinnedEnv,
      log: () => {},
    });
    try {
      const liveRun = line.snapshot().runs.find((r) => r.id === placeholder.hold);
      expect(liveRun?.demand.memoryBytes).toBe(3584 * MIB);
    } finally {
      placeholder.close();
    }
    let endedPlaceholder = line.endedRuns().find((r) => r.id === placeholder.hold);
    for (let i = 0; i < 40 && !endedPlaceholder; i++) {
      await new Promise((r) => setTimeout(r, 100));
      endedPlaceholder = line.endedRuns().find((r) => r.id === placeholder.hold);
    }
    expect(endedPlaceholder).toBeDefined();
    expect(endedPlaceholder?.kind).toBeUndefined();

    // 3. Older launcher without `suggest`: runs through the same `rerun` (runAsHold) path,
    //    omits `--kind`, and passes platform-sized BUILD_NEEDS fallback (5632 MiB on Linux, 6144 on macOS).
    const fakeBin = join(dir, "old-bin");
    mkdirSync(fakeBin, { recursive: true });
    const fakeLoad = join(fakeBin, "infinitary-load-axi");
    const recordedFlags = join(dir, "old-flags.txt");
    writeFileSync(
      fakeLoad,
      `#!/bin/sh
if [ "$#" -eq 0 ]; then exit 0; fi
if [ "$1" = "suggest" ]; then exit 2; fi
if [ "$1" = "run" ]; then
  shift
  FLAGS=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--kind" ]; then exit 99; fi
    if [ "$1" = "--" ]; then shift; break; fi
    FLAGS="$FLAGS $1"
    shift
  done
  printf '%s' "$FLAGS" > ${JSON.stringify(recordedFlags)}
  export INFINITARY_LOAD_HOLD="old-hold"
  exec "$@"
fi
exit 1
`,
    );
    chmodSync(fakeLoad, 0o755);
    const oldRan = await exec(process.execPath, [script], {
      cwd: dir,
      env: {
        PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
        CI: "",
        BORROWED_PLACE: "",
        INFINITARY_LOAD_HOLD: "",
      },
    });
    expect(JSON.parse(oldRan.stdout.trim())).toEqual(BUILD_NEEDS);
    expect(readFileSync(recordedFlags, "utf8").trim()).toBe(
      `--processors ${BUILD_NEEDS.processors} --memory-mib ${BUILD_NEEDS.memoryMib}`,
    );
  });
});
