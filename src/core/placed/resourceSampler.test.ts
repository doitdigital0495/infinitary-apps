import { mkdtempSync, rmSync } from "node:fs";
import type { CpuInfo } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResourceMemory } from "@shared/resources";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as platform from "../platform";
import { cpuWaitFromStat } from "./cpuWait";
import { DISK_BRAKE_SCAN_MS } from "./diskBrakeWindow";
import { DiskPauses } from "./diskPauses";
import type { ProcessPass } from "./processResources";
import { type CpuWindow, type ProcessWindow, ResourceSampler } from "./resourceSampler";

/**
 * INF-213: the memory seam is asynchronous because a Mac sample reads vm_stat
 * and the pressure sysctl. The observation must carry what that promise returns.
 */
describe("ResourceSampler awaits the memory read", () => {
  it("reports the memory a promise returns", async () => {
    const memory: ResourceMemory = {
      totalBytes: 8 * 1024 ** 3,
      freeBytes: 2 * 1024 ** 3,
      availableBytes: 3 * 1024 ** 3,
    };
    let clock = 0;
    let idle = 10;
    const cpu = (): CpuInfo[] => [
      {
        model: "test",
        speed: 1,
        times: { user: 1, nice: 0, sys: 1, idle: idle++, irq: 0 },
      },
    ];
    let completeProbe: () => void = () => {};
    const pendingProbe = new Promise<undefined>((resolve) => {
      completeProbe = () => resolve(undefined);
    });
    const sampler = new ResourceSampler({
      memory: async () => memory,
      fseventsd: () => pendingProbe,
      cpus: cpu,
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
    });
    try {
      // INF-8106's daemon sensor is optional: a blocked probe must not hold the resource sample.
      expect(await sampler.read()).toMatchObject({ status: "sampled", memory });
    } finally {
      completeProbe();
    }
  });
});

/** INF-1685: cover every refresh interval, retaining the short window after a quiet spell.
 * The CPU delta is a recorded available core from placementCpu.ts (INF-1129).
 * A manual clock makes skipped windows and wrong reported spans deterministic.
 */
describe("accepted CPU refresh windows", () => {
  it("shares concurrent reads, reuses the completed endpoint, and resets after five seconds", async () => {
    let clock = 0;
    let reads = 0;
    const pauses: number[] = [];
    const intervals: CpuWindow[] = []; // INF-2228: expose actual reused CPU endpoints, not request start.

    const sampler = new ResourceSampler({
      observed: (observation, _processes, _started, _window, cpuWindow) => {
        if (observation.status === "sampled" && cpuWindow) intervals.push(cpuWindow);
      },
      memory: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 }),
      cpus: () => {
        const n = ++reads;
        return [
          {
            model: "Recorded CPU",
            speed: 0,
            times: { user: n * 70, nice: 0, sys: n * 120, idle: n * 60, irq: 0 },
          },
        ];
      },
      now: () => clock,
      wait: async (ms) => {
        pauses.push(ms);
        clock += ms;
      },
    });
    const first = sampler.read();
    expect(sampler.read()).toBe(first);
    expect(await first).toMatchObject({ status: "sampled", sampleMs: 250 });
    expect(reads).toBe(2);
    clock += 1750;
    expect(await sampler.read()).toMatchObject({ status: "sampled", sampleMs: 1750 });
    expect(reads).toBe(3);
    clock += 5000;
    expect(await sampler.read()).toMatchObject({ status: "sampled", sampleMs: 5000 });
    expect(reads).toBe(4);
    clock += 5001;
    expect(await sampler.read()).toMatchObject({ status: "sampled", sampleMs: 250 });
    expect(reads).toBe(6);
    expect(pauses).toEqual([250, 250]);
    expect(intervals.map(({ start, end }) => [start, end])).toEqual([
      [0, 250],
      [250, 2000],
      [2000, 7000],
      [12001, 12251],
    ]);
    expect(new Set(intervals.map(({ epoch }) => epoch)).size).toBe(1);
  });

  it("finishes a too-short refresh and refuses reset counters or changed processor counts", async () => {
    let clock = 0;
    let count = 1;
    let reset = false;
    const sampler = new ResourceSampler({
      memory: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 }),
      cpus: () =>
        Array.from({ length: count }, () => ({
          model: "Recorded CPU",
          speed: 0,
          times: {
            user: reset ? 0 : clock * 70,
            nice: 0,
            sys: 0,
            idle: reset ? 0 : clock * 60,
            irq: 0,
          },
        })),
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
    });
    expect(await sampler.read()).toMatchObject({ status: "sampled" });
    clock += 100;
    expect(await sampler.read()).toMatchObject({ status: "sampled", sampleMs: 250 });
    reset = true;
    clock += 1750;
    expect(await sampler.read()).toMatchObject({ status: "unknown", reason: "interrupted" });
    reset = false;
    count = 2;
    clock += 1750;
    expect(await sampler.read()).toMatchObject({ status: "unknown", reason: "interrupted" });
  });

  /**
   * A Mac run of processResources.integration.test.ts read an interrupted refresh: the
   * 69 ms wait that should finish its 250 ms window woke after 68.56 ms, leaving 249.62 ms.
   * Each wait here wakes half a millisecond early, as that one did. Fails when an early
   * wake of the finishing wait reads as an interrupted window.
   */
  it("finishes a window whose waits wake before their millisecond", async () => {
    let clock = 0;
    const pauses: number[] = [];
    const sampler = new ResourceSampler({
      memory: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 }),
      cpus: () => [
        {
          model: "Recorded CPU",
          speed: 0,
          times: { user: clock * 70, nice: 0, sys: 0, idle: clock * 60, irq: 0 },
        },
      ],
      now: () => clock,
      wait: async (ms) => {
        pauses.push(ms);
        clock += ms - 0.5;
      },
    });
    const first = await sampler.read();
    expect(first).toMatchObject({ status: "sampled" });
    if (first.status === "sampled") expect(first.sampleMs).toBeGreaterThanOrEqual(250);
    expect(pauses).toEqual([250, 1]);
    pauses.length = 0;
    clock += 181.06;
    const refreshed = await sampler.read();
    expect(refreshed).toMatchObject({ status: "sampled" });
    if (refreshed.status === "sampled") expect(refreshed.sampleMs).toBeGreaterThanOrEqual(250);
    expect(pauses).toEqual([69, 1]);
  });
});

/**
 * The captain's ask for I/O wait in the resources panel of a Linux work computer.
 * Fixture: the aggregate lines of /proc/stat on that 16-processor Linux VM, two
 * seconds apart, while a synced 4 KiB write kept the disk busy (vmstat read 5% wa).
 */
describe("Linux I/O wait", () => {
  const busy = [
    "cpu  33264 457 11666 15865115 3204 0 2463 0 0 0",
    "cpu  33268 457 11703 15868084 3374 0 2517 0 0 0",
    "cpu  33272 457 11739 15871053 3543 0 2564 0 0 0",
  ];
  const counting = (lines: string[]) => {
    let clock = 0;
    let index = 0;
    return {
      sampler: new ResourceSampler({
        memory: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 }),
        cpus: () => [
          {
            model: "Recorded CPU",
            speed: 0,
            times: { user: clock * 70, nice: 0, sys: 0, idle: clock * 60, irq: 0 },
          },
        ],
        cpuWait: () => cpuWaitFromStat(lines[index++] ?? ""),
        now: () => clock,
        wait: async (ms) => {
          clock += ms;
        },
      }),
      later: (ms: number) => {
        clock += ms;
      },
    };
  };

  it("reports each window's share from the lines read at its two ends, reusing the last end", async () => {
    const { sampler, later } = counting(busy);
    // Ticks of iowait over ticks of user through steal, between consecutive lines.
    expect(await sampler.read()).toMatchObject({ cpu: { ioWaitFraction: 170 / 3234 } });
    later(1750);
    expect(await sampler.read()).toMatchObject({ cpu: { ioWaitFraction: 169 / 3225 } });
  });

  // Linux's proc documentation: the iowait field in /proc/stat decreases in certain conditions.
  it("leaves the share out when iowait steps backwards, keeping the rest of the reading", async () => {
    const { sampler } = counting([
      busy[1] ?? "",
      "cpu  33272 457 11739 15871053 3370 0 2564 0 0 0",
    ]);
    const reading = await sampler.read();
    expect(reading).toMatchObject({ status: "sampled", cpu: { logicalCpus: 1 } });
    expect(reading.status === "sampled" && reading.cpu).not.toHaveProperty("ioWaitFraction");
  });

  /**
   * The review of this change: libuv's counters leave out iowait, so a processor
   * that waited on the disk for a whole window moves none of them. Such a window
   * stays refused, as it was before I/O wait was read, so it gives placement and
   * admission no processor capacity, and it still carries the wait share, which
   * the aggregate line counts on its own. Fixture: that VM's 16 processors and
   * aggregate line, two seconds apart. The VM's disk finished every write too fast
   * to hold a processor that long, so no reading caught it whole.
   */
  describe("a processor that waited on the disk the whole window", () => {
    const first = [
      [182530, 0, 43300, 12353260, 0],
      [203510, 0, 38350, 12362380, 0],
      [208100, 0, 48540, 12340280, 0],
      [131730, 0, 30670, 12424990, 0],
      [223480, 0, 55680, 12308950, 0],
      [189110, 0, 33560, 12386620, 0],
      [292490, 0, 53310, 12252250, 0],
      [245520, 0, 59260, 12302140, 0],
      [575170, 0, 55900, 11970910, 0],
      [401970, 0, 38570, 12167500, 0],
      [221550, 0, 56460, 12324600, 0],
      [178690, 0, 32720, 12399630, 0],
      [272440, 0, 53310, 12279050, 0],
      [219830, 1950, 37160, 12353180, 0],
      [233850, 1940, 49880, 12319910, 0],
      [164130, 670, 27910, 12420890, 0],
    ];
    // Processor 7's 200 idle ticks are counted as iowait instead, as the kernel
    // counts an idle processor whose task waits on the disk.
    const last = [
      [182530, 0, 43300, 12355220, 0],
      [203510, 0, 38350, 12364380, 0],
      [208110, 0, 48550, 12342260, 0],
      [131760, 0, 30680, 12426950, 0],
      [223490, 0, 55680, 12310950, 0],
      [189110, 0, 33560, 12388620, 0],
      [292490, 0, 53310, 12254250, 0],
      [245520, 0, 59260, 12302140, 0],
      [575170, 0, 55900, 11972910, 0],
      [401970, 0, 38570, 12169500, 0],
      [221550, 0, 56470, 12326590, 0],
      [178690, 0, 32720, 12401620, 0],
      [272450, 0, 53320, 12281020, 0],
      [219830, 1950, 37170, 12355180, 0],
      [233910, 1940, 49900, 12321830, 0],
      [164130, 670, 27910, 12422890, 0],
    ];
    const stat = [
      "cpu  394416 457 71465 19696661 8442 0 19238 0 0 0",
      "cpu  394428 457 71472 19699639 8646 0 19240 0 0 0",
    ];
    // Every processor's 200 ticks counted as iowait, so none of their own counters
    // moved; the aggregate line keeps the recorded window's two softirq ticks.
    const allWaiting = [
      "cpu  394416 457 71465 19696661 8442 0 19238 0 0 0",
      "cpu  394416 457 71465 19696661 11642 0 19240 0 0 0",
    ];
    const sampler = (cores: { first: number[][]; last: number[][] }, lines?: string[]) => {
      let clock = 0;
      let read = 0;
      let waitRead = 0;
      return new ResourceSampler({
        memory: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 }),
        cpus: () =>
          (read++ === 0 ? cores.first : cores.last).map(
            ([user = 0, nice = 0, sys = 0, idle = 0, irq = 0]) => ({
              model: "Recorded CPU",
              speed: 0,
              times: { user, nice, sys, idle, irq },
            }),
          ),
        ...(lines ? { cpuWait: () => cpuWaitFromStat(lines[waitRead++] ?? "") } : {}),
        now: () => clock,
        wait: async (ms) => {
          clock += ms;
        },
      });
    };

    it("refuses a still processor beside busy ones, carrying the window's wait share", async () => {
      // Ticks of iowait over ticks of user through steal between the two lines.
      expect(await sampler({ first, last }, stat).read()).toEqual({
        epoch: expect.any(String),
        sequence: 1,
        status: "unknown",
        reason: "interrupted",
        ioWaitFraction: 204 / 3203,
      });
    });

    it("refuses a window where every processor waited, carrying the window's wait share", async () => {
      expect(await sampler({ first, last: first }, allWaiting).read()).toEqual({
        epoch: expect.any(String),
        sequence: 1,
        status: "unknown",
        reason: "interrupted",
        ioWaitFraction: 3200 / 3202,
      });
    });

    it("carries no share where the computer counts no I/O wait", async () => {
      const reading = await sampler({ first, last }).read();
      expect(reading).toMatchObject({ status: "unknown", reason: "interrupted" });
      expect(reading).not.toHaveProperty("ioWaitFraction");
    });
  });
});

/**
 * The captain's ruling on the automatic file change service restart: while the
 * Computer cleanup runbook is off, a computer does not check fseventsd at all.
 */
describe("a read that skips the file change service", () => {
  it("neither probes it nor reports the last reading", async () => {
    let clock = 0;
    let probes = 0;
    const daemon = {
      pid: 4487,
      started: Date.parse("2026-11-23T20:00:00Z"),
      footprintBytes: 75 * 1024 ** 3,
      compressedBytes: 63 * 1024 ** 3,
      cpuPercent: 51,
    };
    const sampler = new ResourceSampler({
      memory: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 }),
      fseventsd: async () => {
        probes++;
        return daemon;
      },
      cpus: () => [
        {
          model: "Recorded CPU",
          speed: 0,
          times: { user: clock, nice: 0, sys: clock, idle: clock, irq: 0 },
        },
      ],
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
    });
    expect(await sampler.read()).toMatchObject({ status: "sampled", fseventsd: daemon });
    expect(probes).toBe(1);
    clock += 10_000;
    const skipped = await sampler.read(undefined, { fseventsd: false });
    expect(skipped).toMatchObject({ status: "sampled" });
    expect(skipped).not.toHaveProperty("fseventsd");
    expect(probes).toBe(1);
  });
});

/**
 * The captain's choice on this change: the disk pause ships on a Mac, and stays
 * off on Linux until Linux has its own task.
 */
describe("which computers check writers at the disk floor", () => {
  const root = { path: "/work", location: { kind: "work-area" as const } };
  let dataDir: string | undefined;
  let sampler: ResourceSampler | undefined;

  afterEach(() => {
    sampler?.dispose();
    sampler = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  });

  const task = {
    taskId: "task",
    root: "/tasks/task",
    temp: "/tasks/task/temp",
    evidence: "/tasks/task/evidence",
  };
  const taskFolders = [task.root, task.temp, task.evidence];

  /** The volume reads the brake makes by its own clock, with no reading asked of the sampler. */
  async function readsAfterOneScan(
    on: NodeJS.Platform,
    watchFirst = false,
    active: (typeof task)[] = [task],
  ): Promise<string[]> {
    vi.spyOn(platform, "hostPlatform").mockReturnValue(on);
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    dataDir = mkdtempSync(join(tmpdir(), "inf-sampler-brake-"));
    const read: string[] = [];
    sampler = new ResourceSampler({
      disk: {
        roots: [root],
        tasks: () => active,
        pauses: new DiskPauses(dataDir),
        discovery: async (paths) => {
          read.push(...paths);
          return new Map(paths.map((path) => [path, null]));
        },
      },
    });
    if (watchFirst) await sampler.readDisk();
    await vi.advanceTimersByTimeAsync(DISK_BRAKE_SCAN_MS);
    return read;
  }

  it("a Mac reads its volumes once a scan is due", async () => {
    expect(await readsAfterOneScan("darwin")).toEqual(["/work", ...taskFolders]);
  });

  // INF-9323's approved plan, part disk-once-per-volume: the watch and the floor pause share one reader.
  it("a Mac's scan reuses what the disk watch's reading already found", async () => {
    expect(await readsAfterOneScan("darwin", true)).toEqual(["/work", ...taskFolders]);
  });

  it("a Mac with no task active here and no paused writer reads nothing for a scan", async () => {
    expect(await readsAfterOneScan("darwin", false, [])).toEqual([]);
  });

  it("a Linux computer never starts a scan", async () => {
    expect(await readsAfterOneScan("linux")).toEqual([]);
  });
});

/**
 * #740 (INF-10486): a shared process table pass may begin well after the
 * sample asked for it and end well before the sample hears back, so the
 * process window is measured from each pass's own begin and end. Fixture: two
 * passes of one real-shaped program whose processor time grew by 500 ms.
 */
describe("a process window measured from its passes", () => {
  it("runs from the first pass's end to the last's, with births compared to the first's start", async () => {
    let clock = 0;
    let reads = 0;
    const row = (cpuMs: number) => ({
      pid: 4173,
      parent: 4168,
      group: 4168,
      started: "linux:31750",
      bornMs: 1_796_687_217_880,
      cpuMs,
      residentBytes: 50136 * 1024,
    });
    // The first pass began 3 s after the sample asked, as one queued behind another does,
    // and the sample heard of each later than it ended: 0.4 s, then 1.9 s.
    const passes: ProcessPass[] = [
      { rows: [row(1310)], began: 3_000, ended: 3_100, beganWall: 1_796_687_300_000 },
      { rows: [row(1810)], began: 6_250, ended: 6_350, beganWall: 1_796_687_303_250 },
    ];
    const windows: (ProcessWindow | undefined)[] = [];
    const sampler = new ResourceSampler({
      memory: () => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 }),
      cpus: () => [
        {
          model: "Recorded CPU",
          speed: 0,
          times: { user: ++reads * 70, nice: 0, sys: reads * 120, idle: reads * 60, irq: 0 },
        },
      ],
      processes: async () => {
        const pass = passes.shift();
        if (!pass) throw new Error("No pass left");
        clock = pass.ended + (passes.length ? 400 : 1_900);
        return pass;
      },
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
      observed: (_observation, _processes, _started, window) => windows.push(window),
    });
    const observation = await sampler.read();
    expect(windows[0]?.firstAt).toBe(1_796_687_300_000);
    expect(windows[0]?.elapsedMs).toBe(3_250);
    if (observation.status !== "sampled" || observation.processes?.status !== "sampled")
      throw new Error("Process observation unavailable");
    // 500 ms of processor time over the passes' 3.25 s.
    expect(observation.processes.other.cpuCores).toBeCloseTo(500 / 3_250, 10);
  });
});
