import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "vite";
import { expect, it, onTestFinished, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";

// INA-450 (INA-417's plan): a cache's counted size is within 5% of the heap it
// holds. The sizes are V8's with pointer compression, which Electron has and
// Node lacks, so the count runs in Electron started as Node.

// A Vite build and one Electron process parsing about 25 MB.
vi.setConfig({ testTimeout: 30_000 });
const PROCESS_MS = 25_000;
/**
 * Recorded sessions of two shapes, one mostly long texts and one mostly small
 * records, so both a string's size and an object's are held to the 5%.
 */
const SESSIONS = [
  "handoff-approval/crewmates/8c300001/sessions/8c300001-235a-429d-a3ec-f812f73b4e00.jsonl",
  "fleet-mixed/supervision/sessions/sample.jsonl",
];
/** Enough copies of them that the heap's own noise is small beside what they hold. */
const COPIES = 60;

it("counts parsed transcript copies within 5% of the heap they hold", async () => {
  const root = resolve(__dirname, "../../..");
  const dir = scratchDir("infinitary-held-bytes-");
  const records = join(dir, "sessions");
  mkdirSync(records);
  const transcript = SESSIONS.map((session) =>
    readFileSync(join(root, "tests/fixtures/replay", session), "utf8"),
  ).join("");
  for (let copy = 0; copy < COPIES; copy++) {
    writeFileSync(join(records, `copy-${copy}.jsonl`), transcript);
  }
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
        input: [
          resolve(__dirname, "heldBytes.ts"),
          resolve(__dirname, "../storage/sessionRecordStore.ts"),
        ],
        output: { format: "es", entryFileNames: "[name].mjs" },
      },
    },
  });
  const entry = join(dir, "measure.mjs");
  writeFileSync(
    entry,
    `import { heldBytes } from "./heldBytes.mjs";
    import { SessionRecordStore } from "./sessionRecordStore.mjs";
    const settle = async () => {
      for (let round = 0; round < 3; round++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        gc();
      }
    };
    const store = new SessionRecordStore(${JSON.stringify(records)});
    const kept = [];
    await settle();
    const before = process.memoryUsage().heapUsed;
    for (let copy = 0; copy < ${COPIES}; copy++) kept.push(store.entries("copy-" + copy));
    await settle();
    const real = process.memoryUsage().heapUsed - before;
    console.log(JSON.stringify({ real, counted: await heldBytes(kept) }));`,
  );

  const electron = createRequire(__filename)("electron") as unknown as string;
  const child = spawn(electron, ["--expose-gc", entry], {
    env: { ...hostEnv(), ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: PROCESS_MS,
    killSignal: "SIGKILL",
  });
  const closed = once(child, "close");
  onTestFinished(async () => {
    child.kill("SIGKILL");
    await closed;
  });
  let out = "";
  let said = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  child.stderr.on("data", (chunk) => {
    said += chunk;
  });
  const [code] = await closed;
  expect(code, said).toBe(0);
  const { real, counted } = JSON.parse(out) as { real: number; counted: number };
  console.info(JSON.stringify({ intent: "INA-450 held bytes", real, counted }));
  expect(real).toBeGreaterThan(10 * 1024 * 1024);
  expect(Math.abs(counted / real - 1)).toBeLessThan(0.05);
});
