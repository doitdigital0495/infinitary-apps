import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "vite";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { PASS_RECORD_MAX_LINES } from "./freezeRecorder";
import { LOCATIONS_KEPT, LOCATIONS_SLACK, type VersionTally } from "./freezeTally";

// SCR-1391: the app ended with "JavaScript heap out of memory" six times in a
// day as the recorder rebuilt a whole file as one string each minute, in the
// one memory region Electron's threads share. Node gives each thread a heap
// of its own, so here a heap too small for either file as one string stands
// in for a region with no gap that large. Sizes are that computer's.
const HEAP_MB = 40;
const VERSION = "0.8.19-alpha.9001";

// Each case writes a file of 27 or 50 MB and starts one Node process; the
// slower one's fastest measured run is 1.5 s (docs/test-cohorts.md, "Budgets").
vi.setConfig({ testTimeout: 10_000 });

let dir: string;
beforeAll(async () => {
  dir = scratchDir("infinitary-freeze-memory-");
  const root = resolve(__dirname, "../../..");
  await build({
    configFile: false,
    logLevel: "silent",
    root,
    resolve: { alias: { "@shared": resolve(root, "src/shared") } },
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: true,
      outDir: dir,
      emptyOutDir: false,
      minify: false,
      target: "node24",
      rollupOptions: {
        input: [resolve(__dirname, "freezeRecorder.ts"), resolve(__dirname, "freezeTally.ts")],
        output: { format: "es", entryFileNames: "[name].mjs" },
      },
    },
  });
});

/** Runs `source` on `path` in a Node process whose every heap is `HEAP_MB`, and answers how it ended. */
async function runSmall(name: string, source: string, path: string): Promise<string> {
  const entry = join(dir, `${name}.mjs`);
  // The tally's thread dies alone when it runs out of heap, and the app survives
  // it by saying nothing: its process would then wait for a file that never comes.
  writeFileSync(
    entry,
    `process.on("worker", (worker) => worker.on("error", (error) => {
      console.error(error.message);
      process.exit(1);
    }));
    ${source}`,
  );
  const child = spawn(process.execPath, [`--max-old-space-size=${HEAP_MB}`, entry, path], {
    env: hostEnv(),
    stdio: ["ignore", "ignore", "pipe"],
  });
  const closed = once(child, "close");
  // A process still waiting for its file ends with the test, so none outlives
  // the scratch folder. It has no deadline of its own: the test's limit counts
  // load time (tests/helpers/budgets.ts), which a spawn timeout cannot.
  onTestFinished(async () => {
    child.kill("SIGKILL");
    await closed;
  });
  let said = "";
  child.stderr.on("data", (chunk) => {
    said += chunk;
  });
  const [code, signal] = await closed;
  const fatal = /FATAL ERROR: .*/.exec(said)?.[0] ?? said;
  return code === 0 ? "ended well" : `${code ?? signal}: ${fatal}`;
}

describe("the freeze recorder's files in a heap smaller than they are", () => {
  it("reads and rewrites a tally with 25,000 call paths", async () => {
    const path = join(dir, "freeze-tally.json");
    const at = "2026-12-22T07:00:00.000Z";
    const locations = Array.from({ length: 25_000 }, (_, index) => ({
      frames: Array.from({ length: 24 }, (_, depth) => ({
        name: `CrewSupervisor.renderWakeContext${depth}`,
        file: "index-DkQ3x1fA.js",
        line: index,
        column: depth,
      })),
      stalls: 1,
      stallMs: 60,
      cpuMs: 50,
      longestMs: 60,
      firstAt: at,
      lastAt: at,
      waited: 0,
      late: 0,
    }));
    const counts = { runs: 15, stalls: 25_000, stallMs: 1_500_000, cpuMs: 1_250_000 };
    const saved = { version: VERSION, ...counts, runningMs: 1, interrupted: 0, locations };
    writeFileSync(path, JSON.stringify({ versions: [saved] }));
    expect(statSync(path).size).toBeGreaterThan(HEAP_MB * 1024 * 1024);

    const ended = await runSmall(
      "tally",
      `import { FreezeTally } from "./freezeTally.mjs";
      import { statSync } from "node:fs";
      const path = process.argv[2];
      const before = statSync(path).ino;
      const tally = new FreezeTally(path, "${VERSION}");
      tally.startRun();
      tally.flush();
      const reading = setInterval(() => {
        if (statSync(path).ino === before) return;
        clearInterval(reading);
        tally.stop();
      }, 20);`,
      path,
    );

    expect(ended).toBe("ended well");
    const { versions } = JSON.parse(readFileSync(path, "utf8")) as { versions: VersionTally[] };
    expect(versions[0]).toMatchObject({ ...counts, runs: 16 });
    expect(versions[0]?.locations.length).toBeLessThanOrEqual(LOCATIONS_KEPT + LOCATIONS_SLACK);
  });

  it("reads and rewrites a day of passes", async () => {
    const path = join(dir, "minute-passes.jsonl");
    const pass = (minute: number) =>
      JSON.stringify({
        at: new Date(Date.UTC(2026, 11, 21, 7, minute)).toISOString(),
        steps: Array.from({ length: 260 }, (_, step) => ({
          name: `message:listTasks${step}`,
          startMs: step * 200,
          syncMs: 3,
          cpuMs: 2,
        })),
      });
    const passes = Array.from({ length: PASS_RECORD_MAX_LINES }, (_, minute) => pass(minute));
    writeFileSync(path, `${passes.join("\n")}\n`);

    const ended = await runSmall(
      "passes",
      `import { FreezeRecorder } from "./freezeRecorder.mjs";
      import { statSync } from "node:fs";
      const path = process.argv[2];
      const before = statSync(path).ino;
      let steps;
      let written = false;
      // The recorder lets go of its steps when it stops, itself or because its watchdog ended.
      const letGo = () => {
        if (!written) console.error("the watchdog ended before it wrote the file");
        process.exit(written ? 0 : 1);
      };
      const source = { listen: (listener) => ((steps = listener), letGo) };
      const recorder = new FreezeRecorder({
        recordPath: path + ".freezes",
        onFreeze() {},
        steps: { source, recordPath: path },
      });
      recorder.start();
      steps.pass({ at: "2026-12-22T07:00:00.000Z", steps: [] });
      const reading = setInterval(() => {
        if (statSync(path).ino === before) return;
        clearInterval(reading);
        written = true;
        recorder.stop();
      }, 20);`,
      path,
    );

    expect(ended).toBe("ended well");
    const written = readFileSync(path, "utf8").split("\n");
    expect(written.slice(0, -2)).toEqual(passes.slice(1));
    expect(written.at(-2)).toBe('{"at":"2026-12-22T07:00:00.000Z","steps":[]}');
    expect(written.at(-1)).toBe("");
  });
});
