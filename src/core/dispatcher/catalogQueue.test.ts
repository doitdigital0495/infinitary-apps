import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoreServices } from "../coreServices";
import { createCoreDispatcher } from "../dispatcher";
import {
  CATALOG_QUEUE_SLOW_MS,
  CATALOG_QUEUE_TIMEOUT_MS,
  createCatalogQueue,
  describeCatalogActor,
} from "./catalogQueue";

/**
 * Intent (SCR-800 / captain ask: time-limit the Settings queue on the fork):
 * each queued Settings change in `catalogTail` has a time limit so one stuck
 * change fails clearly and releases the queue for later changes, and slow or
 * timed-out changes log their channel and actor.
 */
function caughtError(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("Expected promise to reject");
    },
    (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
  );
}

describe("catalogQueue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("exposes bounded defaults below the 2-minute first-mate tool limit", () => {
    expect(CATALOG_QUEUE_SLOW_MS).toBeGreaterThan(0);
    expect(CATALOG_QUEUE_TIMEOUT_MS).toBeGreaterThan(CATALOG_QUEUE_SLOW_MS);
    expect(CATALOG_QUEUE_TIMEOUT_MS).toBeLessThan(120_000);
  });

  it("describes captain and firstmate actors clearly for queue logs", () => {
    expect(describeCatalogActor(undefined)).toBe("captain");
    expect(describeCatalogActor({ kind: "captain" })).toBe("captain");
    expect(describeCatalogActor({ kind: "captain", panel: "Deployments" })).toBe(
      "captain (panel: Deployments)",
    );
    expect(describeCatalogActor({ kind: "captain", view: "mac-view-1" })).toBe(
      "captain (view: mac-view-1)",
    );
    expect(
      describeCatalogActor({
        kind: "firstmate",
        wake: "captain",
        action: "project-settings",
      }),
    ).toBe("firstmate (project-settings, wake: captain)");
    expect(describeCatalogActor({ kind: "firstmate", wake: "scheduled" })).toBe(
      "firstmate (wake: scheduled)",
    );
  });

  it("fails a change that never settles after the time limit and runs the next queued change", async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const queue = createCatalogQueue({
      timeoutMs: 1_000,
      slowMs: 250,
      log: (line) => logs.push(line),
      now: () => Date.now(),
    });

    const stuck = queue.enqueue(
      "inf:repos:configure",
      { kind: "firstmate", wake: "captain", action: "project-settings" },
      () => new Promise<string>(() => {}),
    );
    const stuckError = caughtError(stuck);

    const later = queue.enqueue("inf:settings:notifications:set", { kind: "captain" }, async () => {
      return "applied";
    });

    await vi.advanceTimersByTimeAsync(250);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("inf:repos:configure");
    expect(logs[0]).toContain("firstmate (project-settings, wake: captain)");

    await vi.advanceTimersByTimeAsync(750);
    const error = await stuckError;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('Settings change "inf:repos:configure"');
    expect(error.message).toContain("1s");
    expect(error.message).not.toMatch(/timed out after/i);

    await expect(later).resolves.toBe("applied");
    expect(logs.some((line) => line.includes("exceeded the 1s queue time limit"))).toBe(true);
  });

  it("gives a queued change its own full time limit once it reaches the front", async () => {
    vi.useFakeTimers();
    const queue = createCatalogQueue({
      timeoutMs: 1_000,
      slowMs: 500,
      log: () => {},
      now: () => Date.now(),
    });

    const first = queue.enqueue(
      "inf:repos:configure",
      { kind: "captain" },
      () =>
        new Promise<string>((resolve) => {
          setTimeout(() => resolve("first"), 800);
        }),
    );
    const second = queue.enqueue(
      "inf:automation:save",
      { kind: "firstmate", wake: "captain", action: "automation-edit" },
      () =>
        new Promise<string>((resolve) => {
          setTimeout(() => resolve("second"), 800);
        }),
    );

    await vi.advanceTimersByTimeAsync(800);
    await expect(first).resolves.toBe("first");

    await vi.advanceTimersByTimeAsync(800);
    await expect(second).resolves.toBe("second");
  });

  it("logs nothing for fast changes", async () => {
    const logs: string[] = [];
    const queue = createCatalogQueue({
      timeoutMs: 1_000,
      slowMs: 200,
      log: (line) => logs.push(line),
    });

    const value = await queue.enqueue(
      "inf:settings:notifications:set",
      undefined,
      async () => true,
    );
    expect(value).toBe(true);
    expect(logs).toEqual([]);
  });

  it("absorbs late settlement and late rejection of a timed-out change without blocking", async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const queue = createCatalogQueue({
        timeoutMs: 500,
        slowMs: 100,
        log: (line) => logs.push(line),
        now: () => Date.now(),
      });

      let rejectFirst!: (error: Error) => void;
      const first = queue.enqueue(
        "inf:repos:configure",
        { kind: "firstmate", wake: "captain", action: "project-settings" },
        () =>
          new Promise<string>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      );
      const firstError = caughtError(first);

      let resolveSecond!: (value: string) => void;
      const second = queue.enqueue(
        "inf:automation:save",
        { kind: "captain" },
        () =>
          new Promise<string>((resolve) => {
            resolveSecond = resolve;
          }),
      );
      const secondError = caughtError(second);

      await vi.advanceTimersByTimeAsync(500);
      expect((await firstError).message).toContain("500ms");

      await vi.advanceTimersByTimeAsync(500);
      expect((await secondError).message).toContain("500ms");

      rejectFirst(new Error("late boom"));
      resolveSecond("late ok");
      await vi.advanceTimersByTimeAsync(10);

      const third = await queue.enqueue("inf:settings:notifications:set", undefined, () => "ok");
      expect(third).toBe("ok");
      expect(unhandled).toEqual([]);
      expect(
        logs.some((line) => line.includes("failed after") && line.includes("inf:repos:configure")),
      ).toBe(true);
      expect(
        logs.some((line) => line.includes("settled after") && line.includes("inf:automation:save")),
      ).toBe(true);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("createCoreDispatcher catalogTail queue bounds", () => {
  it("time-limits a stuck catalog change in createCoreDispatcher and applies the next Settings change", async () => {
    const logs: string[] = [];
    let notificationsEnabled = false;
    const repo = {
      id: "r1",
      name: "fork",
      path: "/work/fork",
      origin: "https://github.com/example/fork.git",
      delivery: "direct-pr" as const,
      autonomy: false,
      rigor: "reviewed" as const,
      runsOn: "this-mac" as const,
    };

    const services = {
      repos: {
        list: () => [repo],
        get: (id: string) => (id === repo.id ? repo : undefined),
        checkDetails: () => new Promise<void>(() => {}),
        configure: () => repo,
      },
      settings: {
        getNotificationsEnabled: () => notificationsEnabled,
        setNotificationsEnabled: (enabled: boolean) => {
          notificationsEnabled = enabled;
        },
      },
      notificationsSwitched: () => {},
      ticker: { now: () => Date.now() },
      activityRun: () => undefined,
      tasks: {
        get: () => undefined,
        capture: {
          fileOperation: () => ({ id: "op-1" }),
          reviseOperation: () => {},
        },
        archive: {
          withdrawOperation: () => {},
        },
      },
      supervisor: {
        facts: { activeTasksOnRepo: () => [] },
      },
      policy: { current: () => ({ effective: {} }) },
      broadcastEvent: () => {},
      captainPlaces: { during: <T>(fn: () => T) => fn() },
    } as unknown as CoreServices;

    const dispatch = createCoreDispatcher({
      services,
      host: { app: { version: "1.0.0", platform: "linux" } } as never,
      emit: () => {},
      catalogQueue: {
        timeoutMs: 80,
        slowMs: 25,
        log: (line) => logs.push(line),
      },
    });

    const stuck = dispatch("inf:repos:configure", ["r1", { autonomy: true }], {
      kind: "firstmate",
      wake: "captain",
      action: "project-settings",
      evidence: "Turn on autonomy for fork",
      projectWords: true,
    });
    const stuckError = caughtError(stuck);

    const next = dispatch("inf:settings:notifications:set", [true], { kind: "captain" });

    const error = await stuckError;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('Settings change "inf:repos:configure"');
    expect(error.message).toContain("80ms");

    await expect(next).resolves.toBe(true);
    expect(notificationsEnabled).toBe(true);
    expect(
      logs.some(
        (line) =>
          line.includes("inf:repos:configure") &&
          line.includes("firstmate (project-settings, wake: captain)") &&
          line.includes("still holding the queue"),
      ),
    ).toBe(true);
    expect(
      logs.some(
        (line) =>
          line.includes("inf:repos:configure") &&
          line.includes("exceeded the 80ms queue time limit"),
      ),
    ).toBe(true);
  });
});
