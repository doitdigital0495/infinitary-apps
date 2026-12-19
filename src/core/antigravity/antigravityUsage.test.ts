import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { READING_STALE_AFTER_MS } from "@shared/quota";
import { describe, expect, it, vi } from "vitest";
import type { PushedWindow } from "../quota/pushedQuota";
import {
  AntigravityAllowance,
  type AntigravityAllowanceDeps,
  antigravityAccounts,
  KEEP_CURRENT_FIRST_MS,
  KEEP_CURRENT_MS,
  KEEP_CURRENT_RETRIES,
  KEEP_CURRENT_RETRY_MS,
  type UsageRead,
} from "./antigravityUsage";

/**
 * Intent: INF-7957's approved plan - the Antigravity allowance is read
 * "every five minutes while work runs and on the person's press, never the
 * sign-in token", never while signed out, and the reading is kept for the
 * account so Subscriptions shows it with its age.
 */

const WEEKLY: PushedWindow = {
  windowId: "seven_day",
  status: "allowed",
  utilization: 0.25,
  resetsAt: 1_800_000_000_000,
  at: 1_799_000_000_000,
};

function allowance(
  accounts: { id: string; providerId: string; enabled: boolean }[],
  extra: Partial<AntigravityAllowanceDeps> = {},
) {
  const signedOut = new Set<string>();
  const recorded: [string, PushedWindow][] = [];
  let release: (read: UsageRead) => void = () => {};
  const read = vi.fn(
    () =>
      new Promise<UsageRead>((resolve) => {
        release = resolve;
      }),
  );
  const subject = new AntigravityAllowance({
    accounts: antigravityAccounts(
      () => accounts,
      (id) => signedOut.has(id),
    ),
    record: (accountId, window) => recorded.push([accountId, window]),
    read,
    ...extra,
  });
  return { subject, read, recorded, signedOut, answer: (value: UsageRead) => release(value) };
}

describe("the Antigravity allowance", () => {
  it("reads once per press, and keeps the reading for the Antigravity account", async () => {
    const world = allowance([
      { id: "acct_codex", providerId: "openai-codex", enabled: true },
      { id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
    ]);

    const first = world.subject.onPress();
    // A second press while the report runs shares it.
    const second = world.subject.onPress();
    world.answer({ status: "ok", windows: [WEEKLY] });

    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(world.read).toHaveBeenCalledTimes(1);
    expect(world.recorded).toEqual([["acct_agy", WEEKLY]]);
  });

  it("never runs the report while the account is signed out, or with no account", async () => {
    const world = allowance([
      { id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
    ]);
    world.signedOut.add("acct_agy");

    expect(await world.subject.onPress()).toBe(false);
    expect(await allowance([]).subject.onPress()).toBe(false);
    expect(world.read).not.toHaveBeenCalled();
  });

  it("keeps the last reading when a report cannot be read", async () => {
    const world = allowance([
      { id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
    ]);

    const pressed = world.subject.onPress();
    world.answer({ status: "unreadable", detail: "exit 1" });

    expect(await pressed).toBe(false);
    expect(world.recorded).toEqual([]);
  });

  it("reads every five minutes while a turn runs, and stops when the last turn ends", async () => {
    let now = 0;
    let tick: (() => void) | undefined;
    let interval: number | undefined;
    const stopped = vi.fn();
    const workingReads = vi.fn();
    const world = allowance(
      [{ id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true }],
      {
        now: () => now,
        every: (run, ms) => {
          tick = run;
          interval = ms;
          return stopped;
        },
        onWorkingRead: workingReads,
      },
    );

    // The first turn reads at once, since nothing was read yet.
    world.subject.onTurn(true);
    expect(interval).toBe(300_000);
    expect(world.read).toHaveBeenCalledTimes(1);
    world.answer({ status: "ok", windows: [WEEKLY] });
    await vi.waitFor(() => expect(workingReads).toHaveBeenCalledTimes(1));

    // A second crewmate's turn shares the same timer and reads nothing new.
    world.subject.onTurn(true);
    expect(world.read).toHaveBeenCalledTimes(1);

    now = 300_000;
    tick?.();
    expect(world.read).toHaveBeenCalledTimes(2);
    world.answer({ status: "ok", windows: [WEEKLY] });
    await vi.waitFor(() => expect(workingReads).toHaveBeenCalledTimes(2));

    world.subject.onTurn(false);
    expect(stopped).not.toHaveBeenCalled();
    world.subject.onTurn(false);
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it("a turn that starts within five minutes of the last reading waits for the timer", async () => {
    let now = 0;
    const world = allowance(
      [{ id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true }],
      {
        now: () => now,
        every: () => () => {},
      },
    );

    const pressed = world.subject.onPress();
    world.answer({ status: "ok", windows: [WEEKLY] });
    await pressed;

    now = 299_999;
    world.subject.onTurn(true);
    expect(world.read).toHaveBeenCalledTimes(1);
    world.subject.onTurn(false);

    now = 300_000;
    world.subject.onTurn(true);
    expect(world.read).toHaveBeenCalledTimes(2);
  });

  // INF-9071 part 3: working reads touch only the active account; press reads
  // all enabled signed-in accounts sequentially; active run-out reads other
  // accounts once per episode.
  it("reads only the active account during turns, all enabled accounts on press, and others once on active run-out", async () => {
    const called: string[] = [];
    const recorded: [string, PushedWindow][] = [];
    const onWorkingRead = vi.fn();
    let active: string | undefined = "acct_a";
    const subject = new AntigravityAllowance({
      accounts: antigravityAccounts(
        () => [
          { id: "acct_a", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
          { id: "acct_b", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
          { id: "acct_c", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: false },
        ],
        () => false,
      ),
      activeAccountId: () => active,
      record: (id, window) => recorded.push([id, window]),
      onWorkingRead,
      read: async (account) => {
        if (account) called.push(account.id);
        return { status: "ok", windows: [WEEKLY] };
      },
      every: () => () => {},
    });

    // Working turn reads only the active account.
    subject.onTurn(true);
    await vi.waitFor(() => expect(onWorkingRead).toHaveBeenCalledTimes(1));
    expect(called).toEqual(["acct_a"]);
    subject.onTurn(false);

    // Active run-out reads other enabled accounts once for the episode.
    called.length = 0;
    expect(await subject.onActiveRunOut("acct_a")).toBe(true);
    expect(called).toEqual(["acct_b"]);
    expect(onWorkingRead).toHaveBeenCalledTimes(2);

    // Repeating run-out in the same episode does not re-read.
    called.length = 0;
    expect(await subject.onActiveRunOut("acct_a")).toBe(false);
    expect(called).toEqual([]);

    // After the cut-off clears, a new run-out reads once more.
    subject.clearRunOut("acct_a");
    expect(await subject.onActiveRunOut("acct_a")).toBe(true);
    expect(called).toEqual(["acct_b"]);

    // Person's press reads all enabled signed-in accounts, active first.
    called.length = 0;
    active = "acct_b";
    expect(await subject.onPress()).toBe(true);
    expect(called).toEqual(["acct_b", "acct_a"]);
    expect(recorded.filter(([id]) => id === "acct_c")).toEqual([]);
  });
});

/**
 * Intent: a weekly reading older than READING_STALE_AFTER_MS drops its seat
 * out of the weighted pace; the captain asked that it be fixed and "stays
 * read", so every enabled signed-in account is read on a timer under that
 * limit, one failed poll cannot age it past the limit, and a stopped or
 * ineligible account is never read or kept.
 */
describe("the standing Antigravity read", () => {
  const ACCOUNTS = [
    { id: "acct_a", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
    { id: "acct_b", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
    { id: "acct_off", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: false },
    { id: "acct_out", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
  ];

  /** A manual clock: timers fire only when `advance` passes them. */
  function clock() {
    let now = 0;
    const timers = new Map<number, { at: number; every?: number; run: () => void }>();
    let nextId = 0;
    const add = (run: () => void, ms: number, every?: number) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, ...(every ? { every } : {}), run });
      return () => void timers.delete(id);
    };
    return {
      every: (run: () => void, ms: number) => add(run, ms, ms),
      after: (run: () => void, ms: number) => add(run, ms),
      pending: () => timers.size,
      async advance(ms: number) {
        const end = now + ms;
        for (;;) {
          const due = [...timers.entries()]
            .filter(([, timer]) => timer.at <= end)
            .sort((x, y) => x[1].at - y[1].at)[0];
          if (!due) break;
          const [id, timer] = due;
          now = timer.at;
          if (timer.every) timer.at += timer.every;
          else timers.delete(id);
          timer.run();
          for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
        }
        now = end;
      },
    };
  }

  function standing(
    reads: (accountId: string) => UsageRead | Promise<UsageRead>,
    extra: Partial<AntigravityAllowanceDeps> = {},
  ) {
    const time = clock();
    const started: string[] = [];
    let running = 0;
    let overlapped = false;
    const onWorkingRead = vi.fn();
    const world = allowance(ACCOUNTS, {
      read: async (account) => {
        running += 1;
        if (running > 1) overlapped = true;
        started.push(account?.id ?? "");
        try {
          return await reads(account?.id ?? "");
        } finally {
          running -= 1;
        }
      },
      onWorkingRead,
      every: time.every,
      after: time.after,
      ...extra,
    });
    world.signedOut.add("acct_out");
    return { ...world, time, started, onWorkingRead, overlapped: () => overlapped };
  }

  const OK: UsageRead = { status: "ok", windows: [WEEKLY] };

  it("reads each enabled signed-in account a minute after starting and every twenty minutes, one at a time, inside the stale limit", async () => {
    const world = standing(() => OK);
    world.subject.keepCurrent();
    expect(KEEP_CURRENT_MS + KEEP_CURRENT_RETRIES * KEEP_CURRENT_RETRY_MS).toBeLessThan(
      READING_STALE_AFTER_MS,
    );
    expect(world.started).toEqual([]);

    await world.time.advance(KEEP_CURRENT_FIRST_MS);
    expect(world.started).toEqual(["acct_a", "acct_b"]);
    expect(world.onWorkingRead).toHaveBeenCalledTimes(1);

    await world.time.advance(KEEP_CURRENT_MS);
    expect(world.started).toEqual(["acct_a", "acct_b", "acct_a", "acct_b"]);
    expect(world.recorded.map(([id]) => id)).toEqual(["acct_a", "acct_b", "acct_a", "acct_b"]);
    expect(world.overlapped()).toBe(false);
  });

  it("reads a failed account again within the grace and then stops trying", async () => {
    let failing = true;
    const world = standing((id) =>
      id === "acct_a" && failing ? { status: "unreadable", detail: "timed out" } : OK,
    );
    world.subject.keepCurrent();
    await world.time.advance(KEEP_CURRENT_FIRST_MS);
    failing = false;
    world.started.length = 0;
    world.recorded.length = 0;

    // The poll at the first minute failed for acct_a; its retry reads only acct_a.
    await world.time.advance(KEEP_CURRENT_RETRY_MS);
    expect(world.started).toEqual(["acct_a"]);
    expect(world.recorded.map(([id]) => id)).toEqual(["acct_a"]);

    // Nothing further is scheduled for it once it reads.
    await world.time.advance(KEEP_CURRENT_RETRY_MS * 3);
    expect(world.started).toEqual(["acct_a"]);
  });

  it("gives up on an account after the retries so the healthy cadence is unchanged", async () => {
    const world = standing((id) => (id === "acct_a" ? { status: "missing" } : OK));
    world.subject.keepCurrent();
    await world.time.advance(KEEP_CURRENT_FIRST_MS);
    world.started.length = 0;
    await world.time.advance(KEEP_CURRENT_RETRY_MS * 3);
    expect(world.started).toEqual(Array(KEEP_CURRENT_RETRIES).fill("acct_a"));
  });

  it("keeps nothing and starts nothing once stopped, even for a read already running", async () => {
    let release: (read: UsageRead) => void = () => {};
    const world = standing(() => new Promise<UsageRead>((resolve) => (release = resolve)));
    const stop = world.subject.keepCurrent();
    await world.time.advance(KEEP_CURRENT_FIRST_MS);
    expect(world.started).toEqual(["acct_a"]);

    stop();
    release(OK);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    await world.time.advance(KEEP_CURRENT_MS * 2);
    expect(world.recorded).toEqual([]);
    expect(world.onWorkingRead).not.toHaveBeenCalled();
    expect(world.started).toEqual(["acct_a"]);
    expect(world.time.pending()).toBe(0);
  });

  it("does not read an account that became ineligible while its read waited in the queue", async () => {
    let release: (read: UsageRead) => void = () => {};
    const world = standing((id) =>
      id === "acct_a" ? new Promise<UsageRead>((resolve) => (release = resolve)) : OK,
    );
    world.subject.keepCurrent();
    await world.time.advance(KEEP_CURRENT_FIRST_MS);
    // acct_b waits behind acct_a's read; the person signs it out meanwhile.
    world.signedOut.add("acct_b");
    release(OK);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(world.started).toEqual(["acct_a"]);
    expect(world.recorded.map(([id]) => id)).toEqual(["acct_a"]);
  });
});
