import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CustomFileConnection } from "@shared/customApiFile";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CustomApiFileSource } from "./customApiFileSource";

/** The system's own watch, unless a test refuses it or lets it succeed without ever firing. */
const system = vi.hoisted(() => ({ watch: "real" as "real" | "refused" | "silent" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    watch: (...args: Parameters<typeof fs.watch>) => {
      if (system.watch === "refused")
        throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
      if (system.watch === "silent") return { on: () => {}, close: () => {} };
      return fs.watch(...args);
    },
  };
});

const fixture = readFileSync(join(__dirname, "fixtures", "connectionFile.json"), "utf8");
const sources: CustomApiFileSource[] = [];
afterEach(() => {
  for (const source of sources.splice(0)) source.close();
  system.watch = "real";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function source(watchRetryMs?: number) {
  let saved: string | null = null;
  const applied: (string[] | null)[] = [];
  const disk = { full: false };
  const result = new CustomApiFileSource({
    path: () => saved,
    save: (path) => {
      saved = path;
    },
    apply: (connections: CustomFileConnection[] | null) => {
      if (disk.full) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      applied.push(connections?.map((connection) => connection.name) ?? null);
    },
    ...(watchRetryMs ? { watchRetryMs } : {}),
  });
  result.start();
  sources.push(result);
  return { source: result, applied, disk, saved: () => saved };
}

it("reads the chosen file now and again whenever it changes, and never writes it", async () => {
  const path = join(scratchDir("connection-file-"), "models.json");
  writeFileSync(path, fixture);
  const { source: file, applied, saved } = source();

  const view = await file.set(path);
  expect(saved()).toBe(path);
  expect(view.path).toBe(path);
  expect(view.connections.map((connection) => connection.name)).toEqual([
    "my-provider",
    "my-local-server",
  ]);
  expect(applied).toEqual([["my-provider", "my-local-server"]]);

  // An editor saving the file: picked up without a restart.
  const edited = JSON.parse(fixture);
  delete edited.providers["my-local-server"];
  writeFileSync(path, JSON.stringify(edited));
  await expect.poll(() => applied.length, { timeout: 5000 }).toBe(2);
  expect(applied[1]).toEqual(["my-provider"]);
  expect(readFileSync(path, "utf8")).toBe(JSON.stringify(edited));
});

it("keeps the last good reading while the file is broken or gone, and says why", async () => {
  const path = join(scratchDir("connection-file-"), "models.json");
  writeFileSync(path, fixture);
  const { source: file, applied } = source();
  await file.set(path);

  writeFileSync(path, '{ "providers": ');
  await expect.poll(() => file.view().failure, { timeout: 5000 }).toBe("invalid");
  expect(file.view().connections).toHaveLength(2);

  rmSync(path);
  await expect.poll(() => file.view().failure, { timeout: 5000 }).toBe("missing");
  expect(file.view().connections).toHaveLength(2);
  expect(applied).toHaveLength(1);

  // Choosing no file ends every hold the file made.
  const none = await file.set(null);
  expect(none).toEqual({ path: null, connections: [] });
  expect(applied.at(-1)).toBeNull();
});

it("picks up a file whose folder appears only after it was chosen", async () => {
  const folder = join(scratchDir("connection-file-"), "synced-later");
  const path = join(folder, "models.json");
  const { source: file, applied } = source(100);
  expect((await file.set(path)).failure).toBe("missing");

  mkdirSync(folder);
  writeFileSync(path, fixture);
  await expect.poll(() => applied, { timeout: 5000 }).toEqual([["my-provider", "my-local-server"]]);

  // Watched now: a later edit is read too.
  const edited = JSON.parse(fixture);
  delete edited.providers["my-local-server"];
  writeFileSync(path, JSON.stringify(edited));
  await expect.poll(() => applied.at(-1), { timeout: 5000 }).toEqual(["my-provider"]);
});

/** The longest an edit may wait while the folder cannot be watched. */
const FEW_SECONDS_MS = 3_000;

/** A chosen file whose folder refuses a watch, under a clock the test moves. */
async function unwatchedFile() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  system.watch = "refused";
  const path = join(scratchDir("connection-file-"), "models.json");
  writeFileSync(path, fixture);
  const world = source(FEW_SECONDS_MS / 3);
  await world.source.set(path);
  expect(world.applied).toEqual([["my-provider", "my-local-server"]]);
  return {
    ...world,
    dropLocalServer: () => {
      const edited = JSON.parse(fixture);
      delete edited.providers["my-local-server"];
      writeFileSync(path, JSON.stringify(edited));
    },
    // Two timers wait, the watch's retry and the next read; during a read, only the retry's.
    passFewSeconds: async () => {
      vi.advanceTimersByTime(FEW_SECONDS_MS);
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(2));
    },
  };
}

it("applies an edit within seconds while the folder cannot be watched, and only an edit", async () => {
  const file = await unwatchedFile();
  file.dropLocalServer();
  await file.passFewSeconds();
  expect(file.applied.slice(1)).toEqual([["my-provider"]]);

  await file.passFewSeconds();
  expect(file.applied).toHaveLength(2);

  // A watch the system takes again ends the reads: the retry comes due before
  // the next read does, and that read then leaves no timer behind.
  system.watch = "silent";
  vi.advanceTimersByTime(FEW_SECONDS_MS / 3);
  vi.advanceTimersByTime(FEW_SECONDS_MS);
  expect(vi.getTimerCount()).toBe(0);
});

it("applies an edit at a later read when applying it failed", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const file = await unwatchedFile();
  file.disk.full = true;
  file.dropLocalServer();
  await file.passFewSeconds();
  expect(file.applied).toHaveLength(1);
  expect(warned).toHaveBeenCalled();

  file.disk.full = false;
  await file.passFewSeconds();
  expect(file.applied.slice(1)).toEqual([["my-provider"]]);
});

it("refuses a path that is not a full one", async () => {
  const { source: file, saved } = source();
  await expect(file.set("models.json")).rejects.toThrow();
  expect(saved()).toBeNull();
});
