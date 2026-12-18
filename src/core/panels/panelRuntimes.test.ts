import { describe, expect, it } from "vitest";
import type { HostChildProcess } from "../host";
import { openInMemoryDatabase } from "../storage/db";
import type { PanelChildMessage, PanelParentMessage } from "./panelProtocol";
import {
  type PanelClock,
  type PanelRuntimeServices,
  PanelRuntimes,
  PanelStoppedError,
} from "./panelRuntimes";
import { type PanelRuntimeIdentity, type PanelStop, PanelStops } from "./panelStops";

/**
 * The watch's decisions on a controlled clock (INF-2205 piece B, the
 * approved plan: "Derive/document liveness deadlines from healthy operation
 * and test decisions with controlled clocks"; "Sleep, hidden drawing and
 * connection loss do not establish panel blame"). The process is a stand-in
 * that beats only when told; the real process is the integration test's.
 */

const BEAT = 250;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const SILENCE = 10_000;
const START = 60_000;

class ManualClock implements PanelClock {
  t = 0;
  private timers: { at: number; every: number | null; fn: () => void; id: number }[] = [];
  private ids = 0;
  now = () => this.t;
  wall = () => new Date(Date.UTC(2026, 10, 2, 9, 0, 0) + this.t);
  setInterval = (fn: () => void, ms: number) => this.add(fn, ms, ms);
  setTimeout = (fn: () => void, ms: number) => this.add(fn, ms, null);
  clearInterval = (handle: unknown) => this.remove(handle as number);
  clearTimeout = (handle: unknown) => this.remove(handle as number);
  private add(fn: () => void, ms: number, every: number | null): number {
    this.ids += 1;
    this.timers.push({ at: this.t + ms, every, fn, id: this.ids });
    return this.ids;
  }
  private remove(id: number): void {
    this.timers = this.timers.filter((timer) => timer.id !== id);
  }
  advance(ms: number, each?: () => void): void {
    const end = this.t + ms;
    for (;;) {
      const next = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.t = next.at;
      if (next.every === null) this.remove(next.id);
      else next.at += next.every;
      each?.();
      next.fn();
    }
    this.t = end;
  }
  /** Moves time forward with no timer firing: the whole computer asleep. */
  sleep(ms: number): void {
    this.t += ms;
    for (const timer of this.timers) timer.at = Math.max(timer.at, this.t);
  }
}

class StandIn implements HostChildProcess {
  readonly pid = 4242;
  sent: PanelParentMessage[] = [];
  killed = 0;
  private listeners: ((message: unknown) => void)[] = [];
  private exits: ((code: number | null) => void)[] = [];
  postMessage = (message: unknown) => {
    this.sent.push(message as PanelParentMessage);
  };
  onMessage = (listener: (message: unknown) => void) => {
    this.listeners.push(listener);
  };
  onExit = (listener: (code: number | null) => void) => {
    this.exits.push(listener);
  };
  kill = () => {
    this.killed += 1;
    this.exit(null);
  };
  say(message: PanelChildMessage): void {
    for (const listener of this.listeners) listener(message);
  }
  exit(code: number | null): void {
    const exits = this.exits.splice(0);
    for (const listener of exits) listener(code);
  }
}

const services: PanelRuntimeServices = {
  store: { get: () => undefined, set: () => {}, delete: () => {}, list: () => [] },
  sql: async () => ({ refused: "sql_invalid", message: "none" }),
  log: () => {},
};

function setup() {
  const clock = new ManualClock();
  const children: StandIn[] = [];
  const stops = new PanelStops(openInMemoryDatabase());
  const stopped: PanelStop[] = [];
  const runtimes = new PanelRuntimes({
    spawner: {
      spawn: () => {
        const child = new StandIn();
        children.push(child);
        return child;
      },
    },
    stops,
    clock,
    beatMs: BEAT,
    silenceMs: SILENCE,
    startMs: START,
    onStop: (_runtime, stop) => stopped.push(stop),
  });
  return { clock, children, stops, stopped, runtimes };
}

const identity: PanelRuntimeIdentity = {
  source: "yours",
  id: "meter",
  runtime: "live",
  version: "v1",
};

describe("PanelRuntimes' watch", () => {
  it("never stops a panel whose loop keeps beating through a long wait", async () => {
    const { clock, children, runtimes, stopped } = setup();
    const started = runtimes.start(identity, "/tmp/server.mjs", services);
    const child = children[0] as StandIn;
    child.say({ type: "loaded", actions: ["slow"], background: [] });
    const runtime = await started;
    const answer = runtime.invoke("slow", null);
    // A minute of a slow await: the loop is free, so it beats.
    clock.advance(60_000, () => child.say({ type: "beat" }));
    expect(stopped).toEqual([]);
    const call = child.sent.find((m) => m.type === "invoke");
    child.say({
      type: "result",
      call: call?.type === "invoke" ? call.call : 0,
      ok: true,
      value: 7,
    });
    await expect(answer).resolves.toBe(7);
    expect(runtime.state).toBe("running");
  });

  it("stops a loop silent for the deadline, records the stop first, and refuses its waiting calls", async () => {
    const { clock, children, runtimes, stops, stopped } = setup();
    const started = runtimes.start(identity, "/tmp/server.mjs", services);
    const child = children[0] as StandIn;
    child.say({ type: "loaded", actions: ["spin"], background: [] });
    const runtime = await started;
    const answer = runtime.invoke("spin", null);
    clock.advance(SILENCE - BEAT);
    expect(stopped).toEqual([]);
    clock.advance(BEAT);
    await expect(answer).rejects.toThrow(/stopped responding/);
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toMatchObject({ reason: "unresponsive", silentMs: SILENCE, version: "v1" });
    expect(child.killed).toBe(1);
    await flush();
    expect(stops.holding(identity)).toMatchObject({
      reason: "unresponsive",
      termination: "confirmed",
    });
    expect(runtime.state).toBe("stopped");
    await expect(runtime.invoke("spin", null)).rejects.toThrow(/Retry/);
  });

  it("blames no panel for a gap its own watch slept through", async () => {
    const { clock, children, runtimes, stopped } = setup();
    const started = runtimes.start(identity, "/tmp/server.mjs", services);
    const child = children[0] as StandIn;
    child.say({ type: "loaded", actions: [], background: [] });
    await started;
    clock.advance(1_000, () => child.say({ type: "beat" }));
    // The computer sleeps for an hour: no timer of anyone's fires.
    clock.sleep(3_600_000);
    clock.advance(BEAT);
    expect(stopped).toEqual([]);
    clock.advance(5_000, () => child.say({ type: "beat" }));
    expect(stopped).toEqual([]);
  });

  it("stops one whose import never returns, so start rejects with the stop and nothing runs", async () => {
    const { clock, children, runtimes } = setup();
    const started = runtimes.start(identity, "/tmp/server.mjs", services);
    // The process beats once before it imports the module.
    (children[0] as StandIn).say({ type: "beat" });
    clock.advance(SILENCE);
    const error = await started.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PanelStoppedError);
    expect(runtimes.running).toBe(0);
  });

  it("holds a process still starting to its start allowance, not to the silence deadline", async () => {
    const { clock, children, runtimes, stopped } = setup();
    const started = runtimes.start(identity, "/tmp/server.mjs", services);
    const child = children[0] as StandIn;
    // Nothing of the panel runs before the process's first beat.
    clock.advance(START - BEAT);
    expect(stopped).toEqual([]);
    child.say({ type: "beat" });
    child.say({ type: "loaded", actions: ["fill"], background: [] });
    const runtime = await started;
    const answer = runtime.invoke("fill", ["alpha"]);
    const call = child.sent.find((m) => m.type === "invoke");
    child.say({
      type: "result",
      call: call?.type === "invoke" ? call.call : 0,
      ok: true,
      value: { filled: 1 },
    });
    await expect(answer).resolves.toEqual({ filled: 1 });
    // From its first beat, its loop is held to the silence deadline.
    clock.advance(SILENCE);
    expect(stopped).toMatchObject([{ reason: "unresponsive", silentMs: SILENCE }]);
  });

  it("stops a process that never starts once its start allowance has passed", async () => {
    const { clock, runtimes, stopped } = setup();
    const started = runtimes.start(identity, "/tmp/server.mjs", services);
    clock.advance(START - BEAT);
    expect(stopped).toEqual([]);
    clock.advance(BEAT);
    const error = await started.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PanelStoppedError);
    expect(stopped).toMatchObject([{ reason: "unresponsive", silentMs: START }]);
    expect(runtimes.running).toBe(0);
  });

  it("kills by process id when the process outlives its own kill, and says whether its end was seen", async () => {
    const clock = new ManualClock();
    const stops = new PanelStops(openInMemoryDatabase());
    const child = new StandIn();
    child.kill = () => {
      child.killed += 1;
    };
    const killedPids: number[] = [];
    const runtimes = new PanelRuntimes({
      spawner: { spawn: () => child },
      stops,
      clock,
      beatMs: BEAT,
      silenceMs: SILENCE,
      killWaitMs: 2_000,
      killPid: (pid) => killedPids.push(pid),
    });
    const started = runtimes.start(identity, "/tmp/server.mjs", services);
    child.say({ type: "loaded", actions: [], background: [] });
    await started;
    clock.advance(SILENCE);
    expect(stops.holding(identity)?.termination).toBe("pending");
    await flush();
    clock.advance(2_000);
    await flush();
    expect(killedPids).toEqual([4242]);
    clock.advance(2_000);
    await flush();
    expect(stops.holding(identity)?.termination).toBe("unconfirmed");
  });

  it("stops one whose process ended on its own", async () => {
    const { children, runtimes, stopped } = setup();
    const started = runtimes.start(identity, "/tmp/server.mjs", services);
    const child = children[0] as StandIn;
    child.say({ type: "loaded", actions: [], background: [] });
    await started;
    child.exit(1);
    expect(stopped).toMatchObject([{ reason: "exited", silentMs: null, termination: "confirmed" }]);
  });

  it("starts nothing for a live panel a stop holds, at any version, until Retry", async () => {
    const { clock, children, runtimes } = setup();
    const started = runtimes.start(identity, "/tmp/server.mjs", services);
    (children[0] as StandIn).say({ type: "beat" });
    clock.advance(SILENCE);
    await started.catch(() => undefined);
    const next = { ...identity, version: "v2" };
    await expect(runtimes.start(next, "/tmp/server.mjs", services)).rejects.toBeInstanceOf(
      PanelStoppedError,
    );
    expect(children).toHaveLength(1);
    // A draft of the fix is tried apart.
    const draft = runtimes.start({ ...next, runtime: "draft" }, "/tmp/server.mjs", services);
    expect(children).toHaveLength(2);
    (children[1] as StandIn).say({ type: "loaded", actions: [], background: [] });
    await draft;
    expect(runtimes.clear(identity)).toBe(true);
    const again = runtimes.start(next, "/tmp/server.mjs", services);
    (children[2] as StandIn).say({ type: "loaded", actions: [], background: [] });
    await expect(again).resolves.toMatchObject({ state: "running" });
  });

  it("answers no ask of a runtime that was replaced", async () => {
    const writes: string[] = [];
    const { children, runtimes } = setup();
    const started = runtimes.start(identity, "/tmp/server.mjs", {
      ...services,
      store: { ...services.store, set: (key) => writes.push(key) },
    });
    const child = children[0] as StandIn;
    child.say({ type: "loaded", actions: [], background: [] });
    const runtime = await started;
    runtime.dispose();
    child.say({ type: "ask", ask: 1, op: "store.set", input: ["late", 1] });
    expect(writes).toEqual([]);
    expect(child.sent.filter((m) => m.type === "answer")).toEqual([]);
  });
  // The captain's plan for the panel status mark: the app counts each failed
  // run of a panel's background job, at the job's own cadence.
  it("reports each background run with the job's cadence, and nothing for a job it never loaded", async () => {
    const runs: [string, number, string | null][] = [];
    const { children, runtimes } = setup();
    const started = runtimes.start(identity, "/tmp/server.mjs", {
      ...services,
      ran: (task, everyMs, failure) => runs.push([task, everyMs, failure]),
    });
    const child = children[0] as StandIn;
    child.say({
      type: "loaded",
      actions: [],
      background: [{ id: "refresh", everyMs: 3_600_000, declaredMs: 3_600_000 }],
    });
    await started;
    child.say({ type: "ran", task: "refresh", ok: false, message: "Error: 429 Too Many Requests" });
    child.say({ type: "ran", task: "refresh", ok: true });
    child.say({ type: "ran", task: "elsewhere", ok: false, message: "Error: no such job" });
    expect(runs).toEqual([
      ["refresh", 3_600_000, "Error: 429 Too Many Requests"],
      ["refresh", 3_600_000, null],
    ]);
  });

  // Goal: on a clean app quit or VM reboot (SIGTERM), keep panel worker exits
  // from being saved as panel_stops rows, including in-flight starts.
  it("disposes running and starting runtimes on beginShutdown, records no panel_stops, and refuses new starts", async () => {
    const { children, runtimes, stops, stopped } = setup();
    const runningStart = runtimes.start(identity, "/tmp/running.mjs", services);
    const runningChild = children[0] as StandIn;
    runningChild.say({ type: "loaded", actions: [], background: [] });
    const runtime = await runningStart;

    const loadingIdentity: PanelRuntimeIdentity = { ...identity, id: "loading" };
    const loadingStart = runtimes.start(loadingIdentity, "/tmp/loading.mjs", services);
    const loadingChild = children[1] as StandIn;
    // Simulate a child that exits asynchronously after SIGTERM rather than synchronously in kill().
    runningChild.kill = () => {
      runningChild.killed += 1;
    };
    loadingChild.kill = () => {
      loadingChild.killed += 1;
    };

    runtimes.beginShutdown();

    expect(runtime.state).toBe("disposed");
    expect(runtimes.running).toBe(0);
    expect(runningChild.sent).toContainEqual({ type: "stop" });
    expect(loadingChild.sent).toContainEqual({ type: "stop" });
    expect(runningChild.killed).toBe(1);
    expect(loadingChild.killed).toBe(1);
    await expect(loadingStart).rejects.toThrow(/stopped by the app/);

    // Subsequent worker exits (e.g. from SIGTERM during reboot) must not record panel_stops.
    runningChild.exit(null);
    loadingChild.exit(null);
    expect(stopped).toEqual([]);
    expect(stops.holding(identity)).toBeNull();
    expect(stops.holding(loadingIdentity)).toBeNull();

    // New starts racing with shutdown are rejected without spawning or writing stops.
    const lateIdentity: PanelRuntimeIdentity = { ...identity, id: "late" };
    await expect(runtimes.start(lateIdentity, "/tmp/late.mjs", services)).rejects.toThrow(
      /app is quitting/,
    );
    expect(children).toHaveLength(2);
    expect(stops.holding(lateIdentity)).toBeNull();
  });

  // Goal: a quit during startup (before home mode is published) must reach PanelRuntimes
  // via shutdownSignal before personal-panel activation and while workers are already running.
  it("honors shutdownSignal when aborted before construction or while workers are running", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const preChildren: StandIn[] = [];
    const preStops = new PanelStops(openInMemoryDatabase());
    const preRuntimes = new PanelRuntimes({
      spawner: {
        spawn: () => {
          const child = new StandIn();
          preChildren.push(child);
          return child;
        },
      },
      stops: preStops,
      clock: new ManualClock(),
      shutdownSignal: preAborted.signal,
    });
    await expect(preRuntimes.start(identity, "/tmp/pre.mjs", services)).rejects.toThrow(
      /app is quitting/,
    );
    expect(preChildren).toHaveLength(0);
    expect(preStops.holding(identity)).toBeNull();

    const controller = new AbortController();
    const children: StandIn[] = [];
    const stops = new PanelStops(openInMemoryDatabase());
    const stopped: PanelStop[] = [];
    const runtimes = new PanelRuntimes({
      spawner: {
        spawn: () => {
          const child = new StandIn();
          children.push(child);
          return child;
        },
      },
      stops,
      clock: new ManualClock(),
      shutdownSignal: controller.signal,
      onStop: (_runtime, stop) => stopped.push(stop),
    });
    const starting = runtimes.start(identity, "/tmp/during-boot.mjs", services);
    const child = children[0] as StandIn;
    child.say({ type: "loaded", actions: [], background: [] });
    const runtime = await starting;
    child.kill = () => {
      child.killed += 1;
    };

    controller.abort();

    expect(runtime.state).toBe("disposed");
    expect(runtimes.running).toBe(0);
    expect(child.sent).toContainEqual({ type: "stop" });
    child.exit(null);
    expect(stopped).toEqual([]);
    expect(stops.holding(identity)).toBeNull();
  });

  // Goal: a worker killed by SIGTERM between spawn and installing its JS signal handler
  // (before its first message) must not write panel_stops if parent shutdown follows
  // promptly, while definite startup crashes are persisted immediately even if quit follows,
  // and isolated ambiguous startup exits still record panel_stops once grace elapses.
  it("reconciles ambiguous pre-ready exits with imminent shutdown while recording definite startup crashes immediately", async () => {
    // Case 1: ambiguous signal exit (null, as normalized by Electron/Node adapters) before first message,
    // then parent shutdown arrives within grace.
    const shutting = setup();
    const shuttingStart = shutting.runtimes.start(identity, "/tmp/pre-ready-quit.mjs", services);
    const shuttingChild = shutting.children[0] as StandIn;
    shuttingChild.exit(null);
    expect(shutting.stopped).toEqual([]);
    expect(shutting.stops.holding(identity)).toBeNull();

    shutting.runtimes.beginShutdown();
    await expect(shuttingStart).rejects.toThrow(/stopped by the app/);
    shutting.clock.advance(500);
    expect(shutting.stopped).toEqual([]);
    expect(shutting.stops.holding(identity)).toBeNull();

    // Case 2: ambiguous exit before first message outside shutdown -> records panel_stops once grace elapses.
    const isolated = setup();
    const isolatedStart = isolated.runtimes.start(identity, "/tmp/pre-ready-signal.mjs", services);
    const isolatedChild = isolated.children[0] as StandIn;
    isolatedChild.exit(null);
    expect(isolated.stops.holding(identity)).toBeNull();

    isolated.clock.advance(250);
    await expect(isolatedStart).rejects.toBeInstanceOf(PanelStoppedError);
    expect(isolated.stopped).toMatchObject([
      { reason: "exited", silentMs: null, termination: "confirmed" },
    ]);
    expect(isolated.stops.holding(identity)).toMatchObject({
      reason: "exited",
      termination: "confirmed",
    });

    // Case 3: definite startup crash (exit code 1) before quit -> persisted immediately even if quit follows right away.
    const crashed = setup();
    const crashedStart = crashed.runtimes.start(identity, "/tmp/pre-ready-crash.mjs", services);
    const crashedChild = crashed.children[0] as StandIn;
    crashedChild.exit(1);
    expect(crashed.stopped).toMatchObject([
      { reason: "exited", silentMs: null, termination: "confirmed" },
    ]);
    expect(crashed.stops.holding(identity)).toMatchObject({
      reason: "exited",
      termination: "confirmed",
    });
    crashed.runtimes.beginShutdown();
    await expect(crashedStart).rejects.toBeInstanceOf(PanelStoppedError);
    expect(crashed.stops.holding(identity)).toMatchObject({
      reason: "exited",
      termination: "confirmed",
    });
  });
});
