import { describe, expect, it } from "vitest";
import { ProportionalReader, type PssThread } from "./linuxProcesses";

// Intent (MIKO-167 part fork-whole-tree-peak, the review's owed evidence): the optional
// proportional-memory reader is single-flight, never holds back the caller, and a figure
// only joins while it is recent. A stand-in thread stands for a kernel read that stalls;
// its end is under the test's control, which a real read cannot be.
const WANTED = [[4400, 120]] as const;
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function standIn() {
  const clock = { now: 0 };
  const log = { made: 0, reads: 0 };
  let ends!: () => void;
  const ended = new Promise<void>((resolve) => {
    ends = resolve;
  });
  let answer: (value: { pss?: [number, number, number][] } | undefined) => void = () => {};
  const reader = new ProportionalReader(
    (forget) => {
      log.made++;
      const thread: PssThread = {
        read: () => {
          log.reads++;
          return new Promise((resolve) => {
            answer = (value) => {
              // A read that overran its budget drops its thread before the thread ends.
              if (!value) forget(thread);
              resolve(value);
            };
          });
        },
        exited: ended,
      };
      return thread;
    },
    () => clock.now,
  );
  return {
    reader,
    clock,
    log,
    ends,
    answer: (value: Parameters<typeof answer>[0]) => answer(value),
  };
}

describe("the proportional-memory reader", () => {
  it("returns to its caller before the read ends", async () => {
    const f = standIn();
    expect(f.reader.request(WANTED)).toBeUndefined();
    expect(f.log.reads).toBe(1);
    expect(f.reader.figures().size).toBe(0);
    f.answer({ pss: [[4400, 120, 700]] });
    await flush();
    expect(f.reader.figures().get("4400:linux:120")).toBe(700);
  });

  it("starts no second reader while a stalled one has not ended, and one after it ends", async () => {
    const f = standIn();
    f.reader.request(WANTED);
    f.answer(undefined); // the budget passed with the read still running
    await flush();
    f.reader.request(WANTED);
    f.reader.request(WANTED);
    await flush();
    expect(f.log).toEqual({ made: 1, reads: 1 });
    f.ends();
    await flush();
    f.reader.request(WANTED);
    expect(f.log).toEqual({ made: 2, reads: 2 });
  });

  it("joins a figure only while it is recent, counted from when its read began", async () => {
    const f = standIn();
    f.reader.request(WANTED);
    f.clock.now = 9_000; // the read took 9 seconds
    f.answer({ pss: [[4400, 120, 700]] });
    await flush();
    f.clock.now = 9_999;
    expect(f.reader.figures().size).toBe(1);
    f.clock.now = 10_001;
    expect(f.reader.figures().size).toBe(0);
  });
});
