import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { bundleSelfSourceWorker } from "../../../tests/helpers/selfSourceWorkerBundle";
import { sourceInstall } from "../../../tests/helpers/sourceInstall";
import { readSelfSourceOffThread } from "./offThreadRead";
import { readSelfSource, readSelfSourceAsync } from "./resolve";

vi.mock("node:fs", { spy: true });
vi.mock("node:fs/promises", { spy: true });
const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

let worker: string;
beforeAll(async () => {
  worker = await bundleSelfSourceWorker();
});

/** Every filesystem call the source check makes, with its path, as this thread made it. */
const calledHere = () => {
  const { readFileSync, realpathSync, statSync, accessSync } = fs;
  const { readFile, realpath, stat, access } = fsp;
  return Object.entries({
    ...{ readFileSync, realpathSync, statSync, accessSync },
    ...{ readFile, realpath, stat, access },
  }).flatMap(([name, call]) => vi.mocked(call).mock.calls.map(([path]) => `${name} ${path}`));
};

/**
 * The real worker behind an entry that stops its check before it looks up
 * `file`, until this thread says to go on, or for ten seconds: longer than a
 * test may take, and an end for a thread its test left waiting.
 */
function workerHeldAt(file: string) {
  const entry = join(scratchDir("source-worker-held-"), "worker.mjs");
  fs.writeFileSync(
    entry,
    `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { workerData } from "node:worker_threads";
const { realpathSync } = fs;
fs.realpathSync = (path, ...rest) => {
  if (path === ${JSON.stringify(file)}) {
    Atomics.store(workerData.held, 0, 1);
    Atomics.wait(workerData.held, 1, 0, 10_000);
  }
  return realpathSync(path, ...rest);
};
syncBuiltinESMExports();
await import(${JSON.stringify(pathToFileURL(worker).href)});
`,
  );
  const held = new Int32Array(new SharedArrayBuffer(8));
  return {
    entry,
    held,
    reached: () => vi.waitFor(() => expect(Atomics.load(held, 0)).toBe(1), { timeout: 4_000 }),
    goOn: () => {
      Atomics.store(held, 1, 1);
      Atomics.notify(held, 1);
    },
  };
}

// The approved plan's part: the source check held the main thread about
// 400 ms at each opening, so it runs in a worker, still fresh for each one.
describe("the source check off the main thread", () => {
  it("checks the installed source with only the stamp's index lookups on the calling thread", async () => {
    const installed = sourceInstall(scratchDir("source-worker-"));
    const expected = readSelfSource(installed.location);
    expect(expected.availability).toBe("available");
    expect(calledHere()).toContain(`realpathSync ${join(installed.root, installed.files[0])}`);
    vi.clearAllMocks();
    expect(await readSelfSourceOffThread(installed.location, worker)).toEqual(expected);
    expect(calledHere()).toEqual([
      `statSync ${join(installed.root, "self-map.json")}`,
      `statSync ${join(installed.location.resourcesPath, "self-map.json")}`,
    ]);
  });

  it("finds a file lost or replaced since the last opening", async () => {
    const installed = sourceInstall(scratchDir("source-worker-fresh-"));
    const lost = join(installed.root, installed.files[0]);
    const read = () => readSelfSourceOffThread(installed.location, worker);
    expect((await read()).availability).toBe("available");
    fs.rmSync(lost);
    expect(await read()).toMatchObject({
      availability: "unavailable",
      reason: expect.stringContaining(lost),
    });
    const outside = join(installed.location.resourcesPath, "outside.ts");
    fs.writeFileSync(outside, "outside the installed source");
    fs.symlinkSync(outside, lost);
    expect(await read()).toMatchObject({
      availability: "unavailable",
      reason: "An indexed file escapes the source folder.",
    });
  });

  it("gives callers at the same moment one walk, and a later caller its own", async () => {
    const installed = sourceInstall(scratchDir("source-worker-shared-"));
    const read = () => readSelfSourceOffThread(installed.location, worker);
    // Each walk's answer is copied out of its thread, so one object is one walk.
    const [first, second] = await Promise.all([read(), read()]);
    expect(first.availability).toBe("available");
    expect(second).toBe(first);
    const later = await read();
    expect(later).toEqual(first);
    expect(later).not.toBe(first);
  });

  // The walk already running has passed the file and the index has not
  // changed, so sharing it would call a source with a lost file available.
  it("finds a file lost while an earlier caller's walk still runs", async () => {
    const installed = sourceInstall(scratchDir("source-worker-overlap-"));
    const [lost, next] = installed.files.map((file) => join(installed.root, file)) as [
      string,
      string,
    ];
    const { entry, held, reached, goOn } = workerHeldAt(next);
    const read = () => readSelfSourceOffThread({ ...installed.location, held } as never, entry);
    try {
      const earlier = read();
      await reached();
      fs.rmSync(lost);
      const later = read();
      goOn();
      expect((await earlier).availability).toBe("available");
      expect(await later).toMatchObject({
        availability: "unavailable",
        reason: expect.stringContaining(lost),
      });
    } finally {
      goOn();
    }
  });

  it("finds a file lost while a walk in the calling thread still runs", async () => {
    const installed = sourceInstall(scratchDir("source-overlap-here-"));
    const lost = join(installed.root, installed.files[0]);
    const read = () => readSelfSourceOffThread(installed.location, undefined);
    let checked!: () => void;
    let goOn!: () => void;
    const passed = new Promise<void>((done) => (checked = done));
    const held = new Promise<void>((go) => (goOn = go));
    vi.mocked(fsp.access).mockImplementation(async (path, mode) => {
      await actual.access(path, mode);
      if (path !== lost) return;
      checked();
      await held;
    });
    try {
      const shared = [read(), read()];
      expect(shared[1]).toBe(shared[0]);
      await passed;
      fs.rmSync(lost);
      const later = read();
      goOn();
      expect((await shared[0])?.availability).toBe("available");
      expect(await later).toMatchObject({
        availability: "unavailable",
        reason: expect.stringContaining(lost),
      });
    } finally {
      goOn();
      vi.mocked(fsp.access).mockReset();
    }
  });

  it("walks anew for a caller whose source changed while a walk still runs", async () => {
    const installed = sourceInstall(scratchDir("source-worker-stamp-"));
    const modules: Record<string, string | string[]> = installed.map.modules;
    const read = () => readSelfSourceOffThread(installed.location, worker);
    const before = read();
    modules["src/gone.ts"] = "out/main";
    installed.write();
    const after = await read();
    expect(after).toMatchObject({
      availability: "unavailable",
      reason: expect.stringContaining("gone.ts"),
    });
    expect(after).not.toBe(await before);
  });

  it("calls an index that cannot be looked up unavailable instead of failing the opening", async () => {
    const installed = sourceInstall(scratchDir("source-worker-loop-"));
    const index = join(installed.root, "self-map.json");
    fs.rmSync(index);
    fs.symlinkSync(index, index);
    expect(await readSelfSourceOffThread(installed.location, worker)).toMatchObject({
      availability: "unavailable",
      reason: expect.stringContaining("ELOOP"),
    });
  });

  it.each([
    { how: "is missing", source: undefined },
    { how: "ends before it answers", source: "process.exit(3);" },
    { how: "throws", source: 'throw new Error("no thread today");' },
  ])("still checks the source when the worker $how", async ({ source }) => {
    const installed = sourceInstall(scratchDir("source-worker-broken-"));
    const broken = join(scratchDir("source-worker-entry-"), "worker.mjs");
    if (source) fs.writeFileSync(broken, source);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const facts = await readSelfSourceOffThread(installed.location, broken);
      expect(facts).toMatchObject({ availability: "available", commit: installed.map.commit });
      expect(warned).toHaveBeenCalledOnce();
    } finally {
      warned.mockRestore();
    }
  });

  // Processor time, never wall time: a busy computer stretches a walk, not
  // the work this thread does for it. Measured, walking here costs this
  // thread over ten times what the worker does; half leaves room for noise.
  it("costs the calling thread less than half the processor time of walking in it", async () => {
    const installed = sourceInstall(scratchDir("source-worker-cost-"));
    const modules: Record<string, string | string[]> = installed.map.modules;
    const core = join(__dirname, "..");
    fs.cpSync(core, join(installed.root, "src/core"), { recursive: true });
    for (const file of fs.readdirSync(core, { recursive: true, encoding: "utf8" }))
      if (file.endsWith(".ts")) modules[`src/core/${file}`] = "out/main";
    installed.write();
    const cost = async (read: () => Promise<{ availability: string }>) => {
      const start = process.threadCpuUsage();
      const { availability } = await read();
      const { user, system } = process.threadCpuUsage(start);
      expect(availability).toBe("available");
      return user + system;
    };
    const here = await cost(() => readSelfSourceAsync(installed.location));
    const there = await cost(() => readSelfSourceOffThread(installed.location, worker));
    expect(there).toBeLessThan(here / 2);
  });
});
