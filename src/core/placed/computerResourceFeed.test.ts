import type { LoadRun } from "@shared/load";
import { type ComputerResourcesView, RESOURCE_REFRESH_MS } from "@shared/resources";
import { describe, expect, it, vi } from "vitest";
import { ComputerResourceFeed } from "./computerResourceFeed";

// INF-1621 piece 1: crew work, not a screen, must keep the shared reading alive.
describe("resource demand while crew work exists", () => {
  it("starts on task activity, shares the screen cadence, and stops when both demands end", async () => {
    vi.useFakeTimers();
    let working = false;
    let changed = () => {};
    let samples = 0;
    const feed = new ComputerResourceFeed({
      resources: {
        read: () => ({ status: "unknown", reason: "missing" }),
        refresh: async () => {
          samples++;
          return { status: "unknown", reason: "missing" };
        },
        sampledAt: () => undefined,
      },
      computers: () => [{ computerId: null, label: "This computer" }],
      onComputers: () => () => {},
      onWork: (listener) => {
        changed = listener;
        return () => {};
      },
      onContact: () => () => {},
      working: () => working,
      emit: () => {},
      now: () => Date.now(),
    });
    try {
      await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS);
      expect(samples).toBe(0);
      working = true;
      changed();
      await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS);
      expect(samples).toBe(2);
      working = false;
      await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS * 2);
      expect(samples).toBe(2);
    } finally {
      feed.dispose();
      vi.useRealTimers();
    }
  });
});

// INA-493: "one loop on its two-second cadence however many screens, panels or
// task changes ask for it". In the app the home's round keeps an ended heavy
// run on its task, a task change inside the round itself.
describe("asks that arrive while a round is underway", () => {
  it.each(["push", "reading"] as const)(
    "keeps one loop when they come during its %s",
    async (during) => {
      vi.useFakeTimers();
      let asks = 0;
      let rounds = 0;
      let worked = () => {};
      let computersChanged = () => {};
      const askAgain = () => {
        if (asks === 0) return;
        asks--;
        feed.read();
        worked();
        computersChanged();
      };
      const feed: ComputerResourceFeed = new ComputerResourceFeed({
        resources: {
          read: () => ({ status: "unknown", reason: "missing" }),
          refresh: async () => ({ status: "unknown", reason: "missing" }),
          sampledAt: () => undefined,
        },
        computers: () => [{ computerId: null, label: "This computer" }],
        onComputers: (listener) => {
          computersChanged = listener;
          return () => {};
        },
        onWork: (listener) => {
          worked = listener;
          return () => {};
        },
        onContact: () => () => {},
        working: () => true,
        refreshLoad: async () => {
          if (during === "reading") askAgain();
        },
        emit: () => {
          if (during === "push") askAgain();
        },
        now: () => Date.now(),
        step: (_name, run) => {
          rounds++;
          return run();
        },
      });
      try {
        await vi.advanceTimersByTimeAsync(0);
        asks = 5;
        await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS * 5);
        expect(asks).toBe(0);
        rounds = 0;
        await vi.advanceTimersByTimeAsync(RESOURCE_REFRESH_MS * 10);
        // One tick and one completed reading of the one computer, every two seconds.
        expect(rounds).toBe(20);
      } finally {
        feed.dispose();
        vi.useRealTimers();
      }
    },
  );
});

// INF-2420, approved on its card: a task change re-sent every computer's
// reading to every window. It re-sends only when crew work starts or a
// declared run moved, so a wait in the line still shows at once.
describe("what a task change re-sends", () => {
  it("sends when crew work starts or a declared run moves, and nothing for other task writes", async () => {
    vi.useFakeTimers();
    let working = false;
    let worked = () => {};
    let runs: LoadRun[] = [];
    const sent: ComputerResourcesView[] = [];
    const feed = new ComputerResourceFeed({
      resources: {
        read: () => ({ status: "unknown", reason: "missing" }),
        refresh: async () => ({ status: "unknown", reason: "missing" }),
        sampledAt: () => undefined,
      },
      computers: () => [{ computerId: null, label: "This computer" }],
      onComputers: () => () => {},
      onWork: (listener) => {
        worked = listener;
        return () => {};
      },
      onContact: () => () => {},
      working: () => working,
      load: () => ({ status: "fresh", runs }),
      emit: (view) => sent.push(view),
      now: () => Date.now(),
    });
    try {
      worked();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toHaveLength(0);

      working = true;
      worked();
      await vi.advanceTimersByTimeAsync(0);
      const started = sent.length;
      expect(started).toBeGreaterThan(0);

      for (let write = 0; write < 10; write++) worked();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toHaveLength(started);

      const waiting: LoadRun = {
        id: "9b2f4c1e-6a3d-4e8b-9f17-2c5d8a0e4b61",
        taskId: "eed0fad6",
        demand: { cpu: 4, memoryBytes: 8 * 1024 ** 3 },
        state: "waiting",
        ahead: 1,
        reason: "line",
      };
      runs = [waiting];
      worked();
      expect(sent).toHaveLength(started + 1);
      expect(sent.at(-1)?.computers[0]?.load?.runs).toEqual([waiting]);

      // A run's age moves on every reading (INF-7916): an older wait is not a run that moved.
      runs = [{ ...waiting, ageMs: 76 * 60_000 }];
      for (let write = 0; write < 10; write++) worked();
      expect(sent).toHaveLength(started + 1);
    } finally {
      feed.dispose();
      vi.useRealTimers();
    }
  });
});

it("polls disk only while idle and returns to full sampling when work starts", async () => {
  // The disk-watch review keeps idle checks separate from CPU, memory and load demand.
  vi.useFakeTimers();
  let working = false;
  let workChanged = () => {};
  const running = vi.fn(async () => ({ status: "unknown", reason: "missing" }) as const);
  const observed: (string | null)[] = [];
  const feed = new ComputerResourceFeed({
    resources: {
      read: () => ({ status: "unknown", reason: "missing" }),
      refresh: running,
      sampledAt: () => undefined,
    },
    computers: () => [
      { computerId: null, label: "This computer" },
      { computerId: "shop", label: "Workshop" },
    ],
    idleDisk: {
      poll: (_id, accept) => accept(),
      observe: ({ computerId }) => observed.push(computerId),
    },
    onComputers: () => () => {},
    onWork: (listener) => {
      workChanged = listener;
      return () => {};
    },
    onContact: () => () => {},
    working: () => working,
    emit: () => {},
    now: () => Date.now(),
  });
  try {
    await vi.advanceTimersByTimeAsync(5_000);
    expect(observed).toEqual([null, "shop"]);
    expect(running).not.toHaveBeenCalled();
    working = true;
    workChanged();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(observed).toEqual([null, "shop"]);
    expect(running.mock.calls).toHaveLength(6);
  } finally {
    feed.dispose();
    vi.useRealTimers();
  }
});
