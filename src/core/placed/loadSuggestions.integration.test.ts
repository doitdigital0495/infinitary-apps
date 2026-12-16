import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ResourceObservation } from "@shared/resources";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { takeHeavyRunPlace } from "../../../scripts/heavy-run-place";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { AxiChannel, type TaskShell } from "../axi/channel";
import { hostEnv } from "../hostEnv";
import { forkChildProcess } from "../sql/forkChildProcess";
import { openInMemoryDatabase } from "../storage/db";
import { keptLoadRunOf } from "../tasks/keptLoadRuns";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { LoadLine, workLoadLine } from "./loadLine";
import { LoadSuggestionBook } from "./loadSuggestions";
import { readProcesses } from "./processResources";

const exec = promisify(execFile);
vi.setConfig({ testTimeout: 45_000 });

const MIB = 1024 ** 2;
const bin = resolve(__dirname, "../../../resources/axi-bin");
const launcher = join(bin, "infinitary-load-axi");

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

// Intent: MIKO-167 part fork-learned-asks — end-to-end native wrapper accepts --kind without
// --memory-mib once a suggestion exists, prints ask/source/peak, works offline from cached
// suggestions, and scripts/heavy-run-place.ts uses the suggestion in place of fixed Mac numbers.
describe("learned heavy-run asks end-to-end", () => {
  it("uses learned suggestion without --memory-mib, prints ask/source/peak, and refuses <5 runs without --memory-mib", async () => {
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
      suggest: (taskId, kind) => {
        const repoId = tasks.get(taskId)?.repoId;
        return repoId ? book.suggest(repoId, kind, process.platform) : undefined;
      },
    });
    stops.push(() => line.dispose());
    line.observe(room, null);

    let sampling = true;
    const loop = (async () => {
      while (sampling) {
        const rows = await readProcesses();
        if (sampling) line.observe(room, rows);
        await new Promise((r) => setTimeout(r, 250));
      }
    })();
    stops.push(() => {
      sampling = false;
      return loop;
    });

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

    // Seed 5 whole-tree runs into SQLite + LoadSuggestionBook (peaks 2000..2400 MiB -> p95=2400 -> +25%=3000 MiB).
    const seeded = Array.from({ length: 5 }, (_, i) =>
      keptLoadRunOf(
        {
          id: randomUUID(),
          taskId: task.id,
          how: "released",
          demand: { cpu: 1, memoryBytes: 2048 * MIB },
          kind: "unit-check",
          os: process.platform,
          peakBasis: "proportional",
          peakBytes: (2000 + i * 100) * MIB,
          readings: 5,
          endedAgoMs: (5 - i) * 1000,
        },
        null,
        Date.now(),
      ),
    );
    tasks.keepLoadRuns(seeded.map((run) => ({ taskId: task.id, run })));
    for (const { project, run } of tasks.listKeptLoadRuns()) {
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

    // suggest subcommand returns 3000 MiB from 5 runs.
    const suggestedOut = await exec(launcher, ["suggest", "--kind", "unit-check"], {
      cwd: dir,
      env: hostEnv(shell.env),
    });
    expect(suggestedOut.stdout).toContain("memoryMiB: 3000");
    expect(suggestedOut.stdout).toContain("runs: 5");

    // Now run with --kind and NO --memory-mib: succeeds, prints ask/source and peak!
    const ok = runWrapper(shell, dir, [
      "run",
      "--processors",
      "1",
      "--kind",
      "unit-check",
      "--",
      process.execPath,
      "-e",
      "const b=Buffer.alloc(40*1024*1024,1);setTimeout(()=>console.log('ok',b[0]),700)",
    ]);
    expect(await ok.ended).toBe(0);
    expect(ok.stdout()).toBe("ok 1\n");
    expect(ok.stderr()).toContain('ask: 3000 MiB (suggested from 5 runs for kind "unit-check")');
    expect(ok.stderr()).toMatch(
      /peak memory \d+ MiB measured of 3000 MiB suggested for kind "unit-check" \(from 5 runs\)/,
    );

    // Ended run carries kind, os, peakBasis and never command text.
    const ended = line.endedRuns();
    const recorded = ended.find((r) => r.kind === "unit-check");
    expect(recorded).toBeDefined();
    expect(recorded?.demand.memoryBytes).toBe(3000 * MIB);
    expect(recorded?.os).toBe(process.platform);
    expect(recorded?.peakBasis).toBeDefined();
    expect(JSON.stringify(recorded)).not.toContain("Buffer.alloc");
  });

  it("uses cached suggestions on a work computer when home is unreachable after restart", async () => {
    const dir = scratchDir("infinitary-learned-offline-");
    const stateFile = join(dir, "holds.json");
    const suggestionsFile = join(dir, "suggestions.json");

    // Step 1: Home delivers suggestions via inf:computer:load, then disappears.
    const first = workLoadLine({ stateFile, suggestionsFile });
    first.line.observe(room, null);
    first.answer([
      {
        overrides: [],
        endedKept: [],
        suggestions: {
          "repo-offline": {
            build: { memoryBytes: 4200 * MIB, runs: 7 },
          },
        },
        taskProjects: { "task-offline": "repo-offline" },
      },
    ]);
    first.line.dispose();

    // Step 2: Work line restarts with no home contact at all.
    const restarted = workLoadLine({ stateFile, suggestionsFile });
    stops.push(() => restarted.line.dispose());
    restarted.line.observe(room, null);

    let sampling = true;
    const loop = (async () => {
      while (sampling) {
        const rows = await readProcesses();
        if (sampling) restarted.line.observe(room, rows);
        await new Promise((r) => setTimeout(r, 250));
      }
    })();
    stops.push(() => {
      sampling = false;
      return loop;
    });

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
    expect(ok.stderr()).toContain('ask: 4200 MiB (suggested from 7 runs for kind "build")');
    expect(ok.stderr()).toMatch(
      /peak memory .* of 4200 MiB suggested for kind "build" \(from 7 runs\)/,
    );
  });

  it("scripts/heavy-run-place.ts uses the learned suggestion in place of fixed Mac numbers and falls back on older launchers", async () => {
    const dir = scratchDir("infinitary-heavy-place-suggest-");
    const line = new LoadLine({
      stateFile: join(dir, "holds.json"),
      suggest: (_taskId, kind) =>
        kind === "build" ? { memoryBytes: 4800 * MIB, runs: 9 } : undefined,
    });
    stops.push(() => line.dispose());
    line.observe(room, null);

    const channel = await AxiChannel.open({
      spawner: forkChildProcess(entry),
      binDir: bin,
      version: "9.9.9-test",
      keysDir: join(dir, "keys"),
    });
    stops.push(() => channel.close());
    const shell = channel.grant("task-place", { load: line.forTask("task-place") });

    // With a learned suggestion for "build" (4800 MiB vs fixed Mac 6144 MiB):
    const logs: string[] = [];
    const place = await takeHeavyRunPlace("build", {
      env: { ...hostEnv(shell.env), CI: "", BORROWED_PLACE: "", INFINITARY_LOAD_HOLD: "" },
      log: (msg) => logs.push(msg),
    });
    try {
      expect(place.needs).toEqual({ processors: 2, memoryMib: 4800 });
      expect(logs.join("\n")).toContain("4800 MiB");
    } finally {
      place.close();
    }

    // With < 5 runs for "typecheck" (no suggestion): falls back to fixed 2048 MiB.
    const fallbackLogs: string[] = [];
    const fallbackPlace = await takeHeavyRunPlace("typecheck", {
      env: { ...hostEnv(shell.env), CI: "", BORROWED_PLACE: "", INFINITARY_LOAD_HOLD: "" },
      log: (msg) => fallbackLogs.push(msg),
    });
    try {
      expect(fallbackPlace.needs).toEqual({ processors: 2, memoryMib: 2048 });
      expect(fallbackLogs.join("\n")).toContain("2048 MiB");
    } finally {
      fallbackPlace.close();
    }

    // Against an older launcher that rejects `suggest`: falls back to fixed Mac numbers without --kind.
    const fakeBin = join(dir, "old-bin");
    mkdirSync(fakeBin, { recursive: true });
    const fakeLoad = join(fakeBin, "infinitary-load-axi");
    writeFileSync(
      fakeLoad,
      `#!/bin/sh
if [ "$#" -eq 0 ]; then exit 0; fi
if [ "$1" = "suggest" ]; then exit 2; fi
if [ "$1" = "run" ]; then
  for arg in "$@"; do
    if [ "$arg" = "--kind" ]; then exit 99; fi
  done
  echo "old-hold"
  cat >/dev/null
  exit 0
fi
exit 1
`,
    );
    chmodSync(fakeLoad, 0o755);
    const oldPlace = await takeHeavyRunPlace("build", {
      env: {
        PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
        CI: "",
        BORROWED_PLACE: "",
        INFINITARY_LOAD_HOLD: "",
      },
      log: () => {},
    });
    try {
      expect(oldPlace.needs).toEqual({ processors: 2, memoryMib: 6144 });
    } finally {
      oldPlace.close();
    }
  });
});
