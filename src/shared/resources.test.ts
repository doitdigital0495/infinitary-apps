import { describe, expect, it } from "vitest";
import type { DiskResources } from "./diskResources";
import { macBookResourcesView } from "./macBookResourceReading";
import {
  type ComputerResourcesView,
  panelComputerResources,
  taskResourceWords,
  validMemoryUsedBytes,
} from "./resources";

describe("panelComputerResources", () => {
  it("gives a panel installed memory, the figure and pressure, and no raw counts", () => {
    const projected = panelComputerResources(macBookResourcesView);
    const fresh = projected.computers[0]?.reading;
    expect(fresh).toEqual({
      status: "fresh",
      ageMs: 40,
      memoryUsedBytes: 16_436_215_808,
      observation: {
        status: "sampled",
        epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
        sequence: 1,
        sampleMs: 250,
        cpu: { logicalCpus: 10, idleFraction: 0.4 },
        memory: { totalBytes: 25_769_803_776, memoryPressure: "normal" },
      },
    });
    expect(projected.computers[1]?.reading).toEqual({ status: "unknown", reason: "stale" });
  });

  it("omits the figure when the reading has none, rather than reporting zero", () => {
    const first = macBookResourcesView.computers[0];
    if (first?.reading.status !== "fresh") throw new Error("fixture");
    const { memoryUsedBytes: _dropped, ...reading } = first.reading;
    const projected = panelComputerResources({
      computers: [{ ...first, reading }],
    });
    const fresh = projected.computers[0]?.reading;
    expect(fresh?.status).toBe("fresh");
    expect(fresh && "memoryUsedBytes" in fresh).toBe(false);
  });
});

/**
 * The captain's ask for I/O wait and disk in the resources panel of a Linux work
 * computer. Fixture: a reading of that 16-processor Linux VM during a synced write,
 * its ext4 volume holding the app's data at df's 20,178,362,368 used and
 * 138,124,824,576 available of 166,853,431,296 bytes; the volume identity is masked.
 */
describe("a Linux work computer's panel reading", () => {
  const volume = {
    id: 1,
    location: { kind: "app-data" as const },
    volumeIdentity: "0".repeat(64),
    freeBytes: 138_124_824_576,
    totalBytes: 166_853_431_296,
    usedBytes: 20_178_362_368,
    holdsAppData: true as const,
    state: "unknown" as const,
    diagnosing: false,
    growth: [],
  };
  const reading = (disk: DiskResources): ComputerResourcesView => ({
    computers: [
      {
        computerId: "linux-worker",
        label: "Linux worker",
        reading: {
          status: "fresh",
          ageMs: 61,
          memoryUsedBytes: 1_373_110_272,
          observation: {
            epoch: "c1b5e7a2-3f4d-4e8a-9b6c-2d1f0e9a8b7c",
            sequence: 8,
            status: "sampled",
            sampleMs: 2008,
            cpu: {
              logicalCpus: 16,
              idleFraction: 0.9880557398805574,
              ioWaitFraction: 0.05243676742751388,
            },
            memory: {
              totalBytes: 25_195_655_168,
              freeBytes: 15_835_668_480,
              availableBytes: 23_822_544_896,
              swapUsedBytes: 0,
            },
            disk,
          },
        },
      },
    ],
  });

  it("hands a panel the I/O wait share and the app data's disk as df counts it", () => {
    expect(
      panelComputerResources(reading({ incomplete: false, volumes: [volume] })).computers[0]
        ?.reading,
    ).toEqual({
      status: "fresh",
      ageMs: 61,
      memoryUsedBytes: 1_373_110_272,
      disk: { usedBytes: 20_178_362_368, freeBytes: 138_124_824_576, totalBytes: 166_853_431_296 },
      observation: {
        status: "sampled",
        epoch: "c1b5e7a2-3f4d-4e8a-9b6c-2d1f0e9a8b7c",
        sequence: 8,
        sampleMs: 2008,
        cpu: {
          logicalCpus: 16,
          idleFraction: 0.9880557398805574,
          ioWaitFraction: 0.05243676742751388,
        },
        memory: { totalBytes: 25_195_655_168 },
      },
    });
  });

  /**
   * Inputs: a disk warning that began minutes earlier, which keeps the app data's
   * location and the space read then, beside this round's volume, which holds the
   * app data now under the work area's location.
   */
  it("hands the disk this round's probe found, never a disk warning's copy", () => {
    const warning = {
      id: 2,
      location: { kind: "app-data" as const },
      volumeIdentity: "1".repeat(64),
      freeBytes: 138_136_535_040,
      totalBytes: 166_853_431_296,
      usedBytes: 20_166_651_904,
      state: "unknown" as const,
      qualifying: { state: "filling" as const, freeBytes: 138_136_535_040 },
      diagnosing: false,
      growth: [],
    };
    const current = { ...volume, location: { kind: "work-area" as const } };
    expect(
      panelComputerResources(reading({ incomplete: false, volumes: [warning, current] }))
        .computers[0]?.reading,
    ).toMatchObject({
      disk: { usedBytes: 20_178_362_368, freeBytes: 138_124_824_576, totalBytes: 166_853_431_296 },
    });
  });

  it("hands no disk from an incomplete reading or a volume without used space", () => {
    const { usedBytes: _older, ...olderVolume } = volume;
    for (const disk of [
      { incomplete: true, volumes: [volume] },
      { incomplete: false, volumes: [olderVolume] },
    ]) {
      const fresh = panelComputerResources(reading(disk)).computers[0]?.reading;
      expect(fresh?.status).toBe("fresh");
      expect(fresh).not.toHaveProperty("disk");
    }
  });

  /**
   * Input: the unknown reading the receiver makes of a window whose processor
   * times refused it, with processor 7 waiting on the disk throughout; it keeps
   * the window's wait share of 204 iowait ticks in 3,203 (computerResources.test.ts).
   */
  it("hands the wait share of a reading that is otherwise unknown", () => {
    const unknown = { status: "unknown" as const, reason: "unavailable" as const };
    expect(
      panelComputerResources({
        computers: [
          {
            computerId: "linux-worker",
            label: "Linux worker",
            reading: { ...unknown, ioWaitFraction: 204 / 3203 },
          },
        ],
      }).computers[0]?.reading,
    ).toEqual({ ...unknown, ioWaitFraction: 204 / 3203 });
  });
});

describe("validMemoryUsedBytes", () => {
  it("accepts a figure up to installed memory and refuses one past it", () => {
    expect(validMemoryUsedBytes(100, undefined)).toBe(true);
    expect(validMemoryUsedBytes(100, 100)).toBe(true);
    expect(validMemoryUsedBytes(100, 101)).toBe(false);
  });
});

// INF-1621: the real new Use row exposed "1 processes"; numeric readouts keep singular units singular.
describe("task resource words", () => {
  it("renders one process and processor distinctly from plural counts", () => {
    const residentBytes = 48_807_936;
    expect(taskResourceWords({ cpuCores: 1, residentBytes, processCount: 1 })).toMatch(
      /^1\.00 processor · .* · 1 process$/,
    );
    expect(taskResourceWords({ cpuCores: 0, residentBytes, processCount: 2 })).toMatch(
      /^0\.00 processors · .* · 2 processes$/,
    );
  });
});
