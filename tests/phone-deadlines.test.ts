import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepPhoneDiagnostic } from "../scripts/phone-checks";
import {
  endPhoneHang,
  PHONE_COMMAND_BUDGET_MS,
  PHONE_PART_BUDGET_FLOOR_MS,
  PhoneDeadlinePassed,
  phoneMacPace,
  phonePartBudget,
  withinPhoneDeadline,
} from "../scripts/phone-deadlines";
import { runPhoneLog } from "../scripts/phone-failure-logs";
import { PHONE_PART_TIMES, partTimes } from "../scripts/phone-test-plan";
import { hostEnv } from "../src/core/hostEnv";
import { LOAD_CLOCK_TICK_MS, startPhoneLoadClock } from "./helpers/budgets";
import { scratchDir } from "./helpers/scratchDirs";

// INF-5387's plan, piece 1 (the captain: "how can we make them last <30m at max"): a phone check whose screenshot froze
// a simulator waited 3 hours 50 minutes on a test program that could never start again (run 44682920550). The fault
// cannot be made on request, so a stand-in command that never returns, with a child of its own, plays it here.
const STAND_IN = `require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
console.log("waiting on a frozen simulator");
setInterval(() => {}, 1000);`;
const env = hostEnv();
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const childrenOf = (pid: number) =>
  execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter(([, parent]) => parent === pid)
    .map(([own]) => own!);

describe("a frozen simulator's command ends at its deadline", () => {
  // 25 s: five times the case's fastest run on a Mac, 4.3 s, nearly all of it the 1-second deadline and then the hang
  // record's 3-second `sample` of each process (docs/test-cohorts.md, "Budgets"). The test's clock slows only once the
  // one-minute load passes the processor count, which lags a burst, so vitest's 5 s default left a loaded Mac 0.7 s.
  it("ends a command that never returns, with its child, keeps what it waited on, and starts it once", async () => {
    const evidence = scratchDir("phone-deadlines-");
    let started = 0;
    let child: ChildProcess | undefined;
    const closed = new Promise<number | null>((resolve, reject) => {
      started++;
      child = spawn(process.execPath, ["-e", STAND_IN], { env, stdio: ["ignore", "pipe", "pipe"] });
      child.once("error", reject);
      child.once("close", resolve);
    });
    const pid = child!.pid!;
    // The stand-in's own child is running before the deadline passes.
    await new Promise<void>((resolve) => child!.stdout!.once("data", () => resolve()));
    const grandchild = childrenOf(pid)[0];
    expect(grandchild).toBeDefined();
    const ended = withinPhoneDeadline("xcodebuild test-without-building", 1_000, closed, () =>
      endPhoneHang({ name: "xcodebuild test-without-building", pid, evidence, env }),
    );
    const error = await ended.catch((problem: unknown) => problem);
    expect(error).toBeInstanceOf(PhoneDeadlinePassed);
    expect((error as Error).message).toMatch(
      /^xcodebuild test-without-building did not finish within its 0\.0-minute deadline, so the check ended it and retried nothing; what it waited on is in hung-xcodebuild-test-without-building-\d+\.txt$/,
    );
    await closed;
    expect(alive(pid)).toBe(false);
    expect(started).toBe(1);
    const record = readFileSync(
      join(evidence, (error as Error).message.match(/hung-[\w-]+\.txt/)![0]),
      "utf8",
    );
    expect(record).toContain("xcodebuild test-without-building passed its deadline");
    expect(record).toContain(String(pid));
    expect(record).toContain(String(grandchild));
    for (let tries = 0; alive(grandchild!) && tries < 100; tries++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(alive(grandchild!)).toBe(false);
  }, 25_000);

  // INF-12060: the iPhone panels-files part in run 48717586309 failed when its simulator's screen froze, and its
  // xcodebuild then waited eight minutes on a test program it could not start again, until the part's deadline. The
  // stand-in plays that xcodebuild once every test it selected has ended. 25 s, as the case above.
  it("ends a part's command that never returns a minute after its tests ended, long before the part's deadline", async () => {
    const evidence = scratchDir("phone-deadlines-");
    const child = spawn(process.execPath, ["-e", STAND_IN], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
    await new Promise<void>((resolve) => child.stdout!.once("data", () => resolve()));
    const error = await withinPhoneDeadline(
      "xcodebuild test-without-building",
      11.3 * 60_000,
      closed,
      () =>
        endPhoneHang({ name: "xcodebuild test-without-building", pid: child.pid, evidence, env }),
      { after: Promise.resolve(), budget: 1_000 },
    ).catch((problem: unknown) => problem);
    expect(error).toBeInstanceOf(PhoneDeadlinePassed);
    expect((error as Error).message).toMatch(
      /^xcodebuild test-without-building did not finish within 0\.0 minutes of its last test's end, so the check ended it and retried nothing; what it waited on is in hung-xcodebuild-test-without-building-\d+\.txt$/,
    );
    await closed;
    expect(alive(child.pid!)).toBe(false);
  }, 25_000);

  it("gives a test still running its part's whole deadline", async () => {
    // xcodebuild's exit status once its one test passed, 300 ms in; no line has said that the test ended.
    const passed = new Promise<number>((resolve) => setTimeout(() => resolve(0), 300));
    await expect(
      withinPhoneDeadline(
        "xcodebuild test-without-building",
        60_000,
        passed,
        async () => undefined,
        { after: new Promise(() => {}), budget: 50 },
      ),
    ).resolves.toBe(0);
  });

  it("leaves a diagnostic whose close never returns, so the rest of the clean-up runs", async () => {
    const reports: string[] = [];
    const closes: string[] = [];
    await keepPhoneDiagnostic(
      "Simulator log",
      () => new Promise(() => {}),
      (line) => reports.push(line),
      200,
    );
    await keepPhoneDiagnostic(
      "Recording",
      () => closes.push("recording"),
      (line) => reports.push(line),
      200,
    );
    expect(reports).toEqual([
      "Simulator log could not be kept: Error: Simulator log did not finish within its 0.0-minute deadline, so the check ended it and retried nothing; the check went on without it",
    ]);
    expect(closes).toEqual(["recording"]);
  });

  it("ends a simulator log read that never returns and fails it naming the read", async () => {
    const evidence = scratchDir("phone-deadlines-");
    const children = new Set<ChildProcess>();
    await expect(
      runPhoneLog({
        command: process.execPath,
        args: ["-e", "setInterval(() => {}, 1000)"],
        cwd: evidence,
        env,
        children,
        log: join(evidence, "1-xcrun.log"),
        budget: 1_000,
      }),
    ).rejects.toThrow(/did not finish within its 0\.0-minute deadline, so the check ended it/);
    expect(children.size).toBe(0);
  });
});

const times = partTimes(readFileSync(join(import.meta.dirname, "..", PHONE_PART_TIMES), "utf8"))!;

describe("a part's deadline", () => {
  it("is twice the part's recorded time, and at least the floor", () => {
    for (const [part, time] of times)
      expect(phonePartBudget(part, times), part).toBe(
        Math.max(2 * time, PHONE_PART_BUDGET_FLOOR_MS),
      );
  });

  it("counts a part with no recorded time as the median recorded part", () => {
    const sorted = [...times.values()].toSorted((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    expect(phonePartBudget("a-new-part", times)).toBe(
      Math.max(2 * median, PHONE_PART_BUDGET_FLOOR_MS),
    );
  });
});

describe("a Mac's pace", () => {
  const restores: (() => void)[] = [];
  afterEach(() => {
    for (const restore of restores.splice(0)) restore();
    vi.useRealTimers();
  });

  it("reads PHONE_MAC_PACE as a number of at least 1, and 1 when it is unset", () => {
    expect([undefined, "", "  ", "1", "5", " 2.5 "].map(phoneMacPace)).toEqual([
      1, 1, 1, 1, 5, 2.5,
    ]);
  });

  it("refuses any other value before a phone Mac is taken, naming it and what passes", () => {
    for (const text of ["fast", "0.5", "0", "-3", "1e3", "4 minutes"])
      expect(() => phoneMacPace(text), text).toThrow(
        `PHONE_MAC_PACE is ${JSON.stringify(text)}: set it to a number of at least 1, such as 4 for a Mac that takes ` +
          "four times the recorded minutes, or leave it unset for the phone Macs they were recorded on",
      );
  });

  // GitHub's free standard Mac with Xcode 27 ran join-read past 14 minutes where the phone Macs recorded 4.6 (run
  // 50290201170), so its xcodebuild's deadline there, twice that and a command's 4 minutes, ended it.
  it("waits a deadline its pace times as long on the phone clock, and names both minutes when it passes", async () => {
    // The clock captures the timers it ticks and schedules on, and reads the wall through performance, as it starts.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
    });
    const restore = startPhoneLoadClock(4);
    restores.push(restore);
    const budget = phonePartBudget("join-read", times) + PHONE_COMMAND_BUDGET_MS;
    let failure: unknown;
    void withinPhoneDeadline(
      "xcodebuild test-without-building",
      budget,
      new Promise(() => {}),
      async () => undefined,
    ).catch((error: unknown) => {
      failure = error;
    });

    await vi.advanceTimersByTimeAsync(4 * budget - LOAD_CLOCK_TICK_MS);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * LOAD_CLOCK_TICK_MS);
    expect(failure).toBeInstanceOf(PhoneDeadlinePassed);
    const minutes = (budget / 60_000).toFixed(1);
    expect((failure as Error).message).toBe(
      `xcodebuild test-without-building did not finish within its ${minutes}-minute deadline, ` +
        `${((4 * budget) / 60_000).toFixed(1)} minutes at this Mac's pace of 4, so the check ended it and retried nothing`,
    );
  });
});
