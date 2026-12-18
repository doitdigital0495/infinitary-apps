import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { LaunchWatch } from "../core/personal/safeMode";
import { openInMemoryDatabase } from "../core/storage/db";
import { SettingsStore } from "../core/storage/settingsStore";
import { createPanelProcessSpawner, normalizeUtilityExitCode } from "./host/panelProcess";
import { type BeforeQuitEvent, deferCoreDisposal } from "./lifecycle";
import { closeHome, ShellHome } from "./shellHome";

const mockUtilityFork = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ utilityProcess: { fork: mockUtilityFork } }));

it("defers launch-marker disposal until an emitting SQLite query has returned", async () => {
  const db = openInMemoryDatabase();
  const settings = new SettingsStore(db);
  const watch = new LaunchWatch({
    read: () => settings.getLaunchRecord(),
    write: (record) => settings.setLaunchRecord(record),
    schedule: () => () => {},
  });
  watch.begin();

  const lifecycle = new EventEmitter();
  const scheduled: Array<() => void> = [];
  const quit = vi.fn();
  deferCoreDisposal(
    {
      on: (event, listener) => lifecycle.on(event, listener),
      quit,
    },
    () => watch.dispose(),
    { schedule: (run) => scheduled.push(run) },
  );
  db.function("emit_before_quit", () => {
    lifecycle.emit("before-quit", { preventDefault: vi.fn() } satisfies BeforeQuitEvent);
    return 1;
  });

  expect(() => db.prepare("SELECT emit_before_quit()").get()).not.toThrow();
  expect(settings.getLaunchRecord()).toEqual({ pending: true, earlyCrashes: 0 });
  expect(scheduled).toHaveLength(1);

  scheduled[0]?.();
  expect(settings.getLaunchRecord()).toEqual({ pending: false, earlyCrashes: 0 });
  await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
});

it("holds the second quit until the core's disposal has settled", async () => {
  const lifecycle = new EventEmitter();
  const scheduled: Array<() => void> = [];
  const quit = vi.fn();
  let settle!: () => void;
  const settling = new Promise<void>((resolve) => {
    settle = resolve;
  });
  deferCoreDisposal(
    { on: (event, listener) => lifecycle.on(event, listener), quit },
    () => settling,
    { schedule: (run) => scheduled.push(run) },
  );
  lifecycle.emit("before-quit", { preventDefault: vi.fn() } satisfies BeforeQuitEvent);
  scheduled[0]?.();
  // A second quit while the crew settles is held, not run again.
  const again = { preventDefault: vi.fn() } satisfies BeforeQuitEvent;
  lifecycle.emit("before-quit", again);
  expect(again.preventDefault).toHaveBeenCalledOnce();
  expect(scheduled).toHaveLength(1);
  await Promise.resolve();
  expect(quit).not.toHaveBeenCalled();
  settle();
  await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
});

// Goal: mark panel workers as shutting down synchronously inside before-quit
// (before setImmediate and async network/SSH teardown) without touching SQLite.
it("runs beforeDispose synchronously inside before-quit once before deferred disposal", async () => {
  const lifecycle = new EventEmitter();
  const scheduled: Array<() => void> = [];
  const order: string[] = [];
  const quit = vi.fn();
  deferCoreDisposal(
    { on: (event, listener) => lifecycle.on(event, listener), quit },
    () => {
      order.push("dispose");
    },
    {
      schedule: (run) => scheduled.push(run),
      beforeDispose: () => {
        order.push("beforeDispose");
      },
    },
  );

  lifecycle.emit("before-quit", { preventDefault: vi.fn() } satisfies BeforeQuitEvent);
  lifecycle.emit("before-quit", { preventDefault: vi.fn() } satisfies BeforeQuitEvent);
  expect(order).toEqual(["beforeDispose"]);
  expect(scheduled).toHaveLength(1);

  scheduled[0]?.();
  expect(order).toEqual(["beforeDispose", "dispose"]);
  await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
});

// Goal: closeHome must mark panel workers as shutting down before awaiting
// connection.close() and stopSsh().
it("calls core.beginDispose synchronously before closeHome awaits network and SSH teardown", async () => {
  const order: string[] = [];
  let releaseConnection!: () => void;
  const closingConnection = new Promise<void>((resolve) => {
    releaseConnection = resolve;
  });

  const closing = closeHome({
    connection: {
      close: async () => {
        order.push("connection.close:start");
        await closingConnection;
        order.push("connection.close:end");
      },
    },
    stopSsh: async () => {
      order.push("stopSsh");
    },
    core: {
      beginDispose: () => {
        order.push("core.beginDispose");
      },
      dispose: async () => {
        order.push("core.dispose");
      },
    },
  });

  // Synchronously, before connection.close() resolves, beginDispose has already run.
  expect(order).toEqual(["core.beginDispose", "connection.close:start"]);

  releaseConnection();
  await closing;
  expect(order).toEqual([
    "core.beginDispose",
    "connection.close:start",
    "connection.close:end",
    "stopSsh",
    "core.dispose",
  ]);
});

// Goal: a quit during home startup (while startCore or connection.settled() is still
// pending, before Shell.mode is published) must reach PanelRuntimes synchronously via
// shutdownSignal and invoke core.beginDispose once startCore returns.
it("propagates shutdownSignal to startCore and calls core.beginDispose when aborted during startup", async () => {
  const shutdown = new AbortController();
  let seenSignal: AbortSignal | undefined;
  let releaseCore!: () => void;
  const coreReady = new Promise<void>((resolve) => {
    releaseCore = resolve;
  });
  let beginDisposeCalls = 0;

  const home = new ShellHome(
    {
      startCore: async (hooks?: { shutdownSignal?: AbortSignal }) => {
        seenSignal = hooks?.shutdownSignal;
        await coreReady;
        return {
          beginDispose: () => {
            beginDisposeCalls += 1;
          },
          events: { subscribe: () => () => {} },
          services: {
            workDevices: { attach: () => () => {} },
            policy: {
              subscribe: () => () => {},
              current: () => ({ effective: { remoteAccess: { mode: "none" } } }),
            },
            devices: { followNetwork: () => () => {} },
            sshConnections: { start: () => () => Promise.resolve() },
            resetFarewells: { start: () => () => {} },
            preferences: {},
          },
        } as never;
      },
      startConnection: () =>
        ({
          settled: () => Promise.resolve(),
          localDoor: () => null,
          close: () => Promise.resolve(),
        }) as never,
    } as never,
    {
      mode: null,
      attendance: null,
      shutdownSignal: shutdown.signal,
      preferences: { use: () => {} } as never,
      now: () => 0,
      firstMates: {} as never,
      ownPush: () => {},
      readAgainHere: () => {},
      linkBackHere: () => {},
      dropLinks: () => {},
    },
  );

  const starting = home.becomeHome();
  expect(seenSignal).toBe(shutdown.signal);
  expect(seenSignal?.aborted).toBe(false);

  // Abort while startCore is still pending (before mode is published).
  shutdown.abort();
  expect(seenSignal?.aborted).toBe(true);

  releaseCore();
  await starting;
  expect(beginDisposeCalls).toBe(1);
});

// Goal: Electron's utilityProcess forwards raw POSIX SIGTERM (15) as a numeric code;
// normalize POSIX shutdown-signal statuses to null at the adapter without suppressing
// definite crash code 1 or Windows exit codes.
it("normalizes Electron POSIX shutdown-signal exit codes in the panel process adapter without suppressing definite crashes", () => {
  expect(normalizeUtilityExitCode(15, "linux")).toBeNull();
  expect(normalizeUtilityExitCode(143, "linux")).toBeNull();
  expect(normalizeUtilityExitCode(130, "darwin")).toBeNull();
  expect(normalizeUtilityExitCode(129, "linux")).toBeNull();
  expect(normalizeUtilityExitCode(0, "linux")).toBe(0);
  expect(normalizeUtilityExitCode(1, "linux")).toBe(1);
  expect(normalizeUtilityExitCode(15, "win32")).toBe(15);
  expect(normalizeUtilityExitCode(1, "win32")).toBe(1);

  if (process.platform === "win32") return;
  const fakeChild = Object.assign(new EventEmitter(), {
    pid: 4242,
    stdout: null,
    stderr: null,
    postMessage: vi.fn(),
    kill: vi.fn(),
  });
  mockUtilityFork.mockReturnValueOnce(fakeChild);
  const child = createPanelProcessSpawner("/tmp/panelProcess.js").spawn();
  const seen: (number | null)[] = [];
  child.onExit((code) => seen.push(code));
  fakeChild.emit("exit", 15);
  expect(seen).toEqual([null]);

  const crashedChild = Object.assign(new EventEmitter(), {
    pid: 4243,
    stdout: null,
    stderr: null,
    postMessage: vi.fn(),
    kill: vi.fn(),
  });
  mockUtilityFork.mockReturnValueOnce(crashedChild);
  const child2 = createPanelProcessSpawner("/tmp/panelProcess.js").spawn();
  const seen2: (number | null)[] = [];
  child2.onExit((code) => seen2.push(code));
  crashedChild.emit("exit", 1);
  expect(seen2).toEqual([1]);
});
