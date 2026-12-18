import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoreServices } from "../coreServices";
import { createCoreDispatcher } from "../dispatcher";
import { FIRSTMATE_TOOL_TIMEOUT_MS } from "../orchestrator/boundedFirstmateTools";
import {
  CATALOG_QUEUE_SLOW_MS,
  CATALOG_QUEUE_TIMEOUT_MS,
  createCatalogQueue,
  describeCatalogActor,
} from "./catalogQueue";

describe("catalogQueue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("exposes bounded defaults below the first-mate tool limit", () => {
    expect(CATALOG_QUEUE_SLOW_MS).toBeGreaterThan(0);
    expect(CATALOG_QUEUE_TIMEOUT_MS).toBeGreaterThan(CATALOG_QUEUE_SLOW_MS);
    expect(CATALOG_QUEUE_TIMEOUT_MS).toBeLessThan(FIRSTMATE_TOOL_TIMEOUT_MS);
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

  it("releases the queue at the time limit so a later change runs while a stuck change stays pending", async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const queue = createCatalogQueue({
      timeoutMs: 1_000,
      slowMs: 250,
      log: (line) => logs.push(line),
    });

    let stuckSettled = false;
    void queue
      .enqueue(
        "inf:repos:configure",
        { kind: "firstmate", wake: "captain", action: "project-settings" },
        () => new Promise<string>(() => {}),
      )
      .then(() => {
        stuckSettled = true;
      });

    let laterRan = false;
    const later = queue.enqueue("inf:settings:notifications:set", { kind: "captain" }, async () => {
      laterRan = true;
      return "applied";
    });

    await vi.advanceTimersByTimeAsync(250);
    expect(laterRan).toBe(false);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("inf:repos:configure");
    expect(logs[0]).toContain("firstmate (project-settings, wake: captain)");

    await vi.advanceTimersByTimeAsync(750);
    await expect(later).resolves.toBe("applied");
    expect(stuckSettled).toBe(false);
    expect(logs.some((line) => line.includes("exceeded the 1s queue time limit"))).toBe(true);
  });

  it("lets a long-running change finish with its real result after releasing the queue", async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const queue = createCatalogQueue({
      timeoutMs: 1_000,
      slowMs: 250,
      log: (line) => logs.push(line),
    });

    let finishSignIn!: (value: string) => void;
    const signIn = queue.enqueue(
      "inf:accounts:sign-in",
      { kind: "captain" },
      () =>
        new Promise<string>((resolve) => {
          finishSignIn = resolve;
        }),
    );

    const later = queue.enqueue("inf:settings:notifications:set", { kind: "captain" }, async () => {
      return "applied";
    });

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(later).resolves.toBe("applied");

    finishSignIn("signed-in");
    await expect(signIn).resolves.toBe("signed-in");

    let failSignIn!: (error: Error) => void;
    const failingLong = queue.enqueue(
      "inf:accounts:add",
      { kind: "captain" },
      () =>
        new Promise<string>((_resolve, reject) => {
          failSignIn = reject;
        }),
    );
    const afterFailing = queue.enqueue("inf:settings:notifications:set", undefined, () => "ok");

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(afterFailing).resolves.toBe("ok");

    failSignIn(new Error("sign-in cancelled"));
    await expect(failingLong).rejects.toThrow("sign-in cancelled");
    expect(
      logs.some((line) => line.includes("inf:accounts:sign-in") && line.includes("captain")),
    ).toBe(true);
  });

  it("gives a queued change its own full time limit once it reaches the front", async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const queue = createCatalogQueue({
      timeoutMs: 1_000,
      slowMs: 500,
      log: (line) => logs.push(line),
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
    expect(logs.some((line) => line.includes("exceeded the"))).toBe(false);
  });

  it("logs nothing for fast changes even after the slow and limit marks pass", async () => {
    vi.useFakeTimers();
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

    await vi.advanceTimersByTimeAsync(1_500);
    expect(logs).toEqual([]);
  });
});

describe("createCoreDispatcher catalogTail queue bounds", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("releases catalogTail at the limit so later Settings changes apply while a long change finishes", async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    let notificationsEnabled = false;
    let finishCheckDetails!: () => void;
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
        checkDetails: () =>
          new Promise<void>((resolve) => {
            finishCheckDetails = resolve;
          }),
        configure: (_id: string, changes: Record<string, unknown>) => ({ ...repo, ...changes }),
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
        timeoutMs: 1_000,
        slowMs: 250,
        log: (line) => logs.push(line),
      },
    });

    const slowChange = dispatch("inf:repos:configure", ["r1", { autonomy: true }], {
      kind: "firstmate",
      wake: "captain",
      action: "project-settings",
      evidence: "Turn on autonomy for fork",
      projectWords: true,
    });

    const next = dispatch("inf:settings:notifications:set", [true], { kind: "captain" });

    await vi.advanceTimersByTimeAsync(250);
    expect(notificationsEnabled).toBe(false);
    expect(
      logs.some(
        (line) =>
          line.includes("inf:repos:configure") &&
          line.includes("firstmate (project-settings, wake: captain)") &&
          line.includes("still holding the queue"),
      ),
    ).toBe(true);

    await vi.advanceTimersByTimeAsync(750);
    await expect(next).resolves.toBe(true);
    expect(notificationsEnabled).toBe(true);
    expect(
      logs.some(
        (line) =>
          line.includes("inf:repos:configure") && line.includes("exceeded the 1s queue time limit"),
      ),
    ).toBe(true);

    finishCheckDetails();
    await expect(slowChange).resolves.toMatchObject({ id: "r1", autonomy: true });
  });
});
