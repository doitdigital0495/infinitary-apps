import * as fs from "node:fs";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type CallLine, PlacedLedger } from "./placedLedger";

/**
 * How much of a task's kept answers one read takes at its first callback,
 * after a restart and after retention rewrote them. That callback runs on the
 * main thread, where the whole file as one string froze the app and could run
 * it out of memory for a long task (INA-545).
 */
vi.mock("node:fs", { spy: true });

/** The most bytes one read took since the last ask, whichever call read them. */
function largestRead(): number {
  const whole = vi.mocked(fs.readFileSync).mock;
  const pieces = vi.mocked(fs.readSync).mock;
  const sizes = [
    ...whole.results.map(({ value }) => Buffer.byteLength(value as string | Buffer)),
    ...pieces.results.map(({ value }) => value as number),
  ];
  whole.calls.length = whole.results.length = 0;
  pieces.calls.length = pieces.results.length = 0;
  return Math.max(0, ...sizes);
}

it("finds which calls were answered without taking the whole file in one read", () => {
  const dir = scratchDir("placed-ledger-reads-");
  const calls = join(dir, "calls.jsonl");
  const line = (index: number): CallLine => ({
    callId: `read-${index}`,
    channel: "inf:work:tasks",
    after: index,
    answer: "Naïve résumé — ✓ ".repeat(4_000),
  });
  const kept = Array.from({ length: 50 }, (_, index) => line(index));
  writeFileSync(calls, kept.map((each) => `${JSON.stringify(each)}\n`).join(""));
  const size = statSync(calls).size;
  const ledger = new PlacedLedger(dir);

  largestRead();
  expect(ledger.answered("read-new")).toBeUndefined();
  const first = largestRead();
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThan(size / 2);

  ledger.reread();
  expect(ledger.answered("read-new")).toBeUndefined();
  const again = largestRead();
  expect(again).toBeGreaterThan(0);
  expect(again).toBeLessThan(size / 2);

  // The first and last answer, and one that lies across two pieces, are all known.
  for (const each of kept) expect(ledger.answered(each.callId)).toEqual(each);
});
