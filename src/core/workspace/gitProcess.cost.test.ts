import { afterAll, beforeAll, expect, it } from "vitest";
import { bundleGitStarter } from "../../../tests/helpers/gitStarterBundle";
import { hostEnv } from "../hostEnv";
import { forkChildProcess } from "../sql/forkChildProcess";
import { installGitStarter, runGitProcess } from "./gitProcess";

/**
 * The intent (INA-427): the main thread's time per git start does not grow
 * with the memory the app holds. A start on this thread copies the process's
 * memory map, on Linux some 30 ms for each gigabyte of small pages, so a
 * starter process makes them.
 */
beforeAll(async () => installGitStarter(forkChildProcess(await bundleGitStarter())), 60_000);
afterAll(() => installGitStarter(undefined));

it("starts git in the same main-thread time however much memory is held", async () => {
  await perStartMs(); // the first starts load git into the file cache
  const empty = await perStartMs();
  // Half a gigabyte in small pages, written so that each one is mapped.
  const held = Array.from({ length: 8192 }, () => Buffer.alloc(64 * 1024, 1));
  const grown = await perStartMs();
  expect(held).toHaveLength(8192);
  expect(grown - empty).toBeLessThan(5);
});

/** The median time this thread is taken by one start: the call and the turn it queued. */
async function perStartMs(): Promise<number> {
  const samples: number[] = [];
  for (let i = 0; i < 21; i++) {
    const before = performance.now();
    const run = runGitProcess("git", ["--version"], { env: hostEnv(), maxBuffer: 1024 });
    await new Promise((resolve) => setImmediate(resolve));
    samples.push(performance.now() - before);
    await run;
  }
  return samples.sort((a, b) => a - b)[10] ?? Number.NaN;
}
