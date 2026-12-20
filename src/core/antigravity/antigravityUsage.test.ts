import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { READING_STALE_AFTER_MS } from "@shared/quota";
import { describe, expect, it, vi } from "vitest";
import type { PushedWindow } from "../quota/pushedQuota";
import {
  AntigravityAllowance,
  type AntigravityAllowanceDeps,
  antigravityAccounts,
  KEEP_CURRENT_AFTER_MS,
  type UsageRead,
  WORKING_READ_MS,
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
 * out of the weighted pace, so on each quota tick every enabled signed-in
 * account whose reading is getting old is read, through the press path's
 * queue; a missed read is tried again on the next tick, and a stopped or
 * ineligible account is never read or kept.
 */
describe("the standing Antigravity read", () => {
  const ACCOUNTS = [
    { id: "acct_a", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
    { id: "acct_b", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
    { id: "acct_off", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: false },
    { id: "acct_out", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
  ];
  const OK: UsageRead = { status: "ok", windows: [WEEKLY] };

  function standing(reads: (accountId: string) => UsageRead | Promise<UsageRead>) {
    let now = 0;
    const started: string[] = [];
    let running = 0;
    let overlapped = false;
    const onWorkingRead = vi.fn();
    const world = allowance(ACCOUNTS, {
      now: () => now,
      onWorkingRead,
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
    });
    world.signedOut.add("acct_out");
    return {
      ...world,
      started,
      onWorkingRead,
      overlapped: () => overlapped,
      at: (ms: number) => {
        now = ms;
      },
    };
  }

  it("leaves two retry ticks between the due age and the stale limit", () => {
    expect(KEEP_CURRENT_AFTER_MS + 2 * WORKING_READ_MS).toBeLessThan(READING_STALE_AFTER_MS);
  });

  it("reads each enabled signed-in account on its first tick and again once its reading is old enough, one at a time", async () => {
    const world = standing(() => OK);
    expect(await world.subject.readDue()).toBe(true);
    expect(world.started).toEqual(["acct_a", "acct_b"]);

    world.at(KEEP_CURRENT_AFTER_MS - 1);
    expect(await world.subject.readDue()).toBe(false);
    expect(world.started).toEqual(["acct_a", "acct_b"]);

    world.at(KEEP_CURRENT_AFTER_MS);
    expect(await world.subject.readDue()).toBe(true);
    expect(world.started).toEqual(["acct_a", "acct_b", "acct_a", "acct_b"]);
    expect(world.onWorkingRead).toHaveBeenCalledTimes(2);
    expect(world.overlapped()).toBe(false);
  });

  it("tries a failed account again on the next tick while its reading is not stale", async () => {
    let failing = false;
    const world = standing((id) =>
      id === "acct_a" && failing ? { status: "unreadable", detail: "timed out" } : OK,
    );
    await world.subject.readDue();
    world.started.length = 0;

    failing = true;
    world.at(KEEP_CURRENT_AFTER_MS);
    await world.subject.readDue();
    expect(world.started).toEqual(["acct_a", "acct_b"]);

    failing = false;
    world.started.length = 0;
    world.at(KEEP_CURRENT_AFTER_MS + WORKING_READ_MS);
    await world.subject.readDue();
    expect(world.started).toEqual(["acct_a"]);
  });

  it("tries an account past its stale limit once per due age, not every tick", async () => {
    let failing = false;
    const world = standing((id) => (id === "acct_a" && failing ? { status: "missing" } : OK));
    await world.subject.readDue();
    failing = true;
    world.started.length = 0;
    for (
      let at = KEEP_CURRENT_AFTER_MS;
      at <= READING_STALE_AFTER_MS + KEEP_CURRENT_AFTER_MS;
      at += WORKING_READ_MS
    ) {
      world.at(at);
      await world.subject.readDue();
    }
    const triesOfA = world.started.filter((id) => id === "acct_a").length;
    // Every tick from 15 to 30 minutes (until the reading is a tick past stale), then one at 45 and none at 50.
    expect(triesOfA).toBe(5);
  });

  it("backs off an account that never produced a reading after its first try", async () => {
    const world = standing((id) => (id === "acct_a" ? { status: "missing" } : OK));
    for (let at = 0; at <= 60 * 60_000; at += WORKING_READ_MS) {
      world.at(at);
      await world.subject.readDue();
    }
    const triesOfA = world.started.filter((id) => id === "acct_a").length;
    expect(triesOfA).toBe(5);
  });

  it("shares the press path's read in flight instead of queuing it again", async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const world = standing(async () => {
      await gate;
      return OK;
    });
    const pressed = world.subject.onPress();
    const due = world.subject.readDue();
    open();
    await Promise.all([pressed, due]);
    expect(world.started).toEqual(["acct_a", "acct_b"]);
  });

  it("lets a press during a due-only read cover the accounts that read leaves out, and a turn start join it", async () => {
    let open: () => void = () => {};
    let gate = Promise.resolve();
    const world = standing(async () => {
      await gate;
      return OK;
    });
    world.signedOut.add("acct_b");
    await world.subject.readDue();
    world.signedOut.delete("acct_b");
    world.at(KEEP_CURRENT_AFTER_MS - WORKING_READ_MS);
    await world.subject.readDue();
    expect(world.started).toEqual(["acct_a", "acct_b"]);

    gate = new Promise<void>((resolve) => (open = resolve));
    world.at(KEEP_CURRENT_AFTER_MS);
    const due = world.subject.readDue();
    await vi.waitFor(() => expect(world.started).toEqual(["acct_a", "acct_b", "acct_a"]));
    const pressed = world.subject.onPress();
    world.subject.onTurn(true);
    open();
    await Promise.all([due, pressed]);
    world.subject.onTurn(false);
    // The press read acct_b, which the due read left out; nobody read acct_a twice.
    expect(world.started).toEqual(["acct_a", "acct_b", "acct_a", "acct_b"]);
  });

  it("joins a working read already reading the active account instead of reading it twice", async () => {
    let gate = Promise.resolve();
    let open: () => void = () => {};
    const world = standing(async () => {
      await gate;
      return OK;
    });
    gate = new Promise<void>((resolve) => (open = resolve));
    world.subject.onTurn(true);
    await vi.waitFor(() => expect(world.started).toEqual(["acct_a"]));
    world.at(KEEP_CURRENT_AFTER_MS);
    const due = world.subject.readDue();
    open();
    await due;
    world.subject.onTurn(false);
    expect(world.started).toEqual(["acct_a", "acct_b"]);
  });

  it("keeps a joined working read in the batch's coverage after that read ends", async () => {
    const gates = new Map<string, () => void>();
    const world = standing(
      (id) =>
        new Promise<UsageRead>((resolve) => {
          gates.set(id, () => resolve(OK));
        }),
    );
    world.subject.onTurn(true);
    await vi.waitFor(() => expect(world.started).toEqual(["acct_a"]));
    world.at(KEEP_CURRENT_AFTER_MS);
    const due = world.subject.readDue();
    gates.get("acct_a")?.();
    await vi.waitFor(() => expect(world.started).toEqual(["acct_a", "acct_b"]));
    // The working read of acct_a is over while acct_b is still held.
    const pressed = world.subject.onPress();
    gates.get("acct_b")?.();
    await Promise.all([due, pressed]);
    world.subject.onTurn(false);
    expect(world.started).toEqual(["acct_a", "acct_b"]);
  });

  it("keeps nothing for an account paused or signed out while its read was running", async () => {
    let release: (read: UsageRead) => void = () => {};
    const world = standing(() => new Promise<UsageRead>((resolve) => (release = resolve)));
    const due = world.subject.readDue();
    await vi.waitFor(() => expect(world.started).toEqual(["acct_a"]));
    world.signedOut.add("acct_a");
    release(OK);
    world.signedOut.add("acct_b");
    await due;
    expect(world.recorded).toEqual([]);
    expect(world.onWorkingRead).not.toHaveBeenCalled();
  });

  it("reads and keeps nothing while halted, even for a read already running", async () => {
    let release: (read: UsageRead) => void = () => {};
    const world = standing(() => new Promise<UsageRead>((resolve) => (release = resolve)));
    const due = world.subject.readDue();
    await vi.waitFor(() => expect(world.started).toEqual(["acct_a"]));
    world.subject.halt(true);
    release(OK);
    expect(await due).toBe(false);
    expect(world.recorded).toEqual([]);
    expect(world.onWorkingRead).not.toHaveBeenCalled();
    expect(await world.subject.readDue()).toBe(false);
    expect(await world.subject.onActiveRunOut("acct_a")).toBe(false);
    expect(await world.subject.onPress()).toBe(false);
    expect(world.started).toEqual(["acct_a"]);
  });

  it("does not read an account that became ineligible while its read waited in the queue", async () => {
    let release: (read: UsageRead) => void = () => {};
    const world = standing((id) =>
      id === "acct_a" ? new Promise<UsageRead>((resolve) => (release = resolve)) : OK,
    );
    const due = world.subject.readDue();
    await vi.waitFor(() => expect(world.started).toEqual(["acct_a"]));
    world.signedOut.add("acct_b");
    release(OK);
    await due;
    expect(world.started).toEqual(["acct_a"]);
    expect(world.recorded.map(([id]) => id)).toEqual(["acct_a"]);
  });
});
