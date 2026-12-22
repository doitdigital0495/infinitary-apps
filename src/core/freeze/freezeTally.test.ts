import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { FreezeIncident, FreezeLine } from "./freezeRecorder";
import { FreezeTally, LOCATIONS_KEPT, LOCATIONS_SLACK, type VersionTally } from "./freezeTally";

// INF-3044, the captain's ask: "i want the "once per version" alert to cover
// all freezses that happened from that app version". Their chosen plan: one
// summary when the app first starts on the next version, covering every
// stall of the old one, with every location by its count and time, most
// time first.

const OLD = "0.6.3-alpha.280";
const NEXT = "0.6.3-alpha.281";
const build = (version: string) => ({
  computer: "a Mac",
  version,
  commit: "c1e941529438207bf1cca34c437df3c2e9d80477",
  mutable: false,
});

/** INF-2971's audit of alpha.280: its two busiest call paths and the rest. */
const FEED = [
  { name: "listFeed", file: "index.js", line: 52_310, column: 11 },
  { name: "recentFeed", file: "index.js", line: 61_022, column: 7 },
];
const TASK_NAME = [{ name: "resolveKey", file: "index.js", line: 40_118, column: 5 }];
const OTHER = [{ name: "drainWakes", file: "index.js", line: 41_510, column: 9 }];

function stall(index: number, frames: FreezeLine["frames"], wallMs: number): FreezeLine {
  return {
    incidentId: `fz-${index}`,
    status: "completed",
    at: new Date(Date.parse("2026-11-07T08:00:00.000Z") + index * 20_000).toISOString(),
    build: build(OLD),
    wallMs,
    cpuMs: wallMs - 10,
    frames,
    ...(index % 50 === 0 ? { uncertain: "waited" as const } : {}),
  };
}

describe("the per-version freeze tally", () => {
  it("summarizes all of a version's stalls over its runs once, when the next version first starts", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-"), "freeze-tally.json");
    // Two runs of the old version, 600 stalls between them: more than the
    // 500-line record keeps.
    let index = 0;
    for (const run of [300, 300]) {
      const tally = new FreezeTally(path, OLD, build(OLD));
      tally.startRun();
      tally.ran(3 * 60 * 60_000);
      for (let n = 0; n < run; n += 1, index += 1) {
        const frames = index % 3 === 0 ? FEED : index % 3 === 1 ? TASK_NAME : OTHER;
        tally.add(stall(index, frames, frames === FEED ? 180 : frames === TASK_NAME ? 120 : 60));
      }
      tally.stop();
    }

    // The next version's first start: a force-quit stall the old version
    // left unfinished is recovered first and still counts for it.
    const next = new FreezeTally(path, NEXT, build(NEXT));
    next.startRun();
    const unfinished: FreezeIncident = {
      incidentId: "fz-force-quit",
      status: "interrupted",
      at: "2026-11-07T14:00:00.000Z",
      interruptedAt: "2026-11-07T14:05:00.000Z",
      build: build(OLD),
    };
    next.add(unfinished);
    const summaries = await next.takeEarlier();
    next.stop();
    expect(summaries).toHaveLength(1);
    const [summary] = summaries;
    if (!summary) throw new Error("no summary");
    expect(summary).toMatchObject({
      version: OLD,
      build: build(OLD),
      runs: 2,
      runningMs: 6 * 60 * 60_000,
      stalls: 600,
      stallMs: 200 * (180 + 120 + 60),
      interrupted: 1,
      example: { incidentId: "fz-0", wallMs: 180 },
    });
    expect(summary.locations.reduce((sum, location) => sum + location.stalls, 0)).toBe(600);
    expect(summary.locations.map((location) => location.frames)).toEqual([FEED, TASK_NAME, OTHER]);
    expect(summary.locations[0]).toMatchObject({
      stalls: 200,
      stallMs: 200 * 180,
      cpuMs: 200 * 170,
      longestMs: 180,
      firstAt: "2026-11-07T08:00:00.000Z",
      waited: 4,
      late: 0,
    });

    const again = new FreezeTally(path, NEXT, build(NEXT));
    again.startRun();
    expect(await again.takeEarlier()).toEqual([]);
    again.stop();
  });

  it("keeps the current version's stalls across its own restarts", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-same-"), "freeze-tally.json");
    const first = new FreezeTally(path, OLD, build(OLD));
    first.startRun();
    first.add(stall(0, FEED, 180));
    first.stop();
    const second = new FreezeTally(path, OLD, build(OLD));
    second.startRun();
    expect(await second.takeEarlier()).toEqual([]);
    second.add(stall(1, FEED, 200));
    second.stop();
    const next = new FreezeTally(path, NEXT);
    const [summary] = await next.takeEarlier();
    next.stop();
    expect(summary).toMatchObject({ runs: 2, stalls: 2, stallMs: 380 });
    expect(summary?.locations).toHaveLength(1);
  });

  it("answers nothing for a version that ran without a stall", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-quiet-"), "freeze-tally.json");
    const quiet = new FreezeTally(path, OLD, build(OLD));
    quiet.startRun();
    quiet.stop();
    const next = new FreezeTally(path, NEXT);
    expect(await next.takeEarlier()).toEqual([]);
    next.stop();
  });

  // SCR-1391: with no bound, one version's tally reached 25,000 call paths and
  // 48 MB, and rewriting it ended the app with "JavaScript heap out of memory".
  // The old app's file is one line of JSON holding every path.
  it("cuts a large tally an earlier app left to the paths with the most time, and still counts every stall", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-large-"), "freeze-tally.json");
    const paths = LOCATIONS_KEPT + LOCATIONS_SLACK * 3;
    // A name with quotes, brackets and a longer character, as a computed method's can have.
    const name = 'get ["a]}\\"] é';
    const at = "2026-12-22T07:00:00.000Z";
    const locations = Array.from({ length: paths }, (_, index) => ({
      frames: [{ name, file: "index.js", line: index, column: 1 }],
      stalls: 1,
      stallMs: 50 + index,
      cpuMs: 40,
      longestMs: 50 + index,
      firstAt: at,
      lastAt: at,
      waited: 0,
      late: 0,
    }));
    const stallMs = locations.reduce((sum, location) => sum + location.stallMs, 0);
    const counts = { runs: 2, runningMs: 60_000, stalls: paths, stallMs, cpuMs: paths * 40 };
    const example = stall(1, TASK_NAME, 49 + paths);
    writeFileSync(
      path,
      JSON.stringify({
        versions: [
          { version: OLD, ...counts, interrupted: 0, locations, build: build(OLD), example },
          {
            version: "0.6.3-alpha.279",
            runs: 1,
            runningMs: 60_000,
            stalls: 0,
            stallMs: 0,
            cpuMs: 0,
            interrupted: 1,
            locations: [],
            example: { incidentId: "fz-unfinished", status: "interrupted", at },
          },
        ],
      }),
    );

    const next = new FreezeTally(path, NEXT);
    const [summary, bare] = await next.takeEarlier();
    next.stop();

    expect(summary).toMatchObject({ version: OLD, ...counts, build: build(OLD), example });
    expect(summary?.locations.map((location) => location.stallMs)).toEqual(
      Array.from({ length: LOCATIONS_KEPT }, (_, index) => 49 + paths - index),
    );
    expect(summary?.locations[0]?.frames).toEqual([
      { name, file: "index.js", line: paths - 1, column: 1 },
    ]);
    const left = paths - LOCATIONS_KEPT;
    expect(summary?.dropped).toEqual({
      stalls: left,
      stallMs: left * 50 + (left * (left - 1)) / 2,
      cpuMs: left * 40,
    });
    expect(bare).toMatchObject({ version: "0.6.3-alpha.279", locations: [] });
    expect(bare?.dropped).toBeUndefined();
  });

  it("keeps the bound and the dropped counts over restarts of one version", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-bound-"), "freeze-tally.json");
    const each = LOCATIONS_KEPT + LOCATIONS_SLACK + 1;
    for (const run of [0, 1]) {
      const tally = new FreezeTally(path, OLD, build(OLD));
      for (let n = 0; n < each; n += 1)
        tally.add(
          stall(n, [{ name: "poll", file: "index.js", line: run * each + n, column: 1 }], 60),
        );
      tally.stop();
      const saved = JSON.parse(readFileSync(path, "utf8")) as { versions: VersionTally[] };
      expect(saved.versions[0]?.locations.length).toBeLessThanOrEqual(
        LOCATIONS_KEPT + LOCATIONS_SLACK,
      );
    }
    const next = new FreezeTally(path, NEXT);
    const [summary] = await next.takeEarlier();
    next.stop();
    expect(summary).toMatchObject({ stalls: each * 2, stallMs: each * 2 * 60 });
    expect(summary?.locations).toHaveLength(LOCATIONS_KEPT);
    expect(summary?.dropped).toEqual({
      stalls: each * 2 - LOCATIONS_KEPT,
      stallMs: (each * 2 - LOCATIONS_KEPT) * 60,
      cpuMs: (each * 2 - LOCATIONS_KEPT) * 50,
    });
  });

  it("starts empty from a file cut short", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-cut-"), "freeze-tally.json");
    const old = new FreezeTally(path, OLD, build(OLD));
    old.add(stall(0, FEED, 180));
    old.stop();
    writeFileSync(path, readFileSync(path, "utf8").slice(0, -2));
    const next = new FreezeTally(path, NEXT);
    expect(await next.takeEarlier()).toEqual([]);
    next.stop();
  });

  // A summary says its locations and what was dropped add up to the version's
  // counts, so a list with a hole in it must not pass for a whole one.
  it.each([
    [
      "an entry that is no location",
      (list: string) => list.replace('},{"frames', '},null,{"frames'),
    ],
    ["no comma between two locations", (list: string) => list.replace('},{"frames', '}{"frames')],
    ["one location twice", (list: string) => list.replace(/(\{"frames.*?"late":0\})/, "$1,$1")],
    ["a version that is none", (list: string) => list.replace("[{", "[null,{")],
    ["bytes after its end", (list: string) => `${list}\0\0`],
    ["a stall no location holds", (list: string) => list.replace('"stalls":2', '"stalls":3')],
  ])("starts empty from a file with %s", async (_, damage) => {
    const path = join(scratchDir("infinitary-freeze-tally-damaged-"), "freeze-tally.json");
    const old = new FreezeTally(path, OLD, build(OLD));
    old.add(stall(1, FEED, 180));
    old.add(stall(2, TASK_NAME, 120));
    old.stop();
    const whole = readFileSync(path, "utf8");
    const damaged = damage(whole);
    expect(damaged).not.toBe(whole);
    writeFileSync(path, damaged);
    const next = new FreezeTally(path, NEXT);
    expect(await next.takeEarlier()).toEqual([]);
    next.stop();
  });

  it("starts empty from a file listing a location again after the bound cut it", async () => {
    const path = join(scratchDir("infinitary-freeze-tally-again-"), "freeze-tally.json");
    const paths = LOCATIONS_KEPT + LOCATIONS_SLACK;
    const old = new FreezeTally(path, OLD, build(OLD));
    for (let n = 0; n < paths; n += 1)
      old.add(stall(n, [{ name: "poll", file: "index.js", line: n, column: 1 }], 60 + n));
    old.stop();
    const saved = JSON.parse(readFileSync(path, "utf8")) as { versions: VersionTally[] };
    const [version] = saved.versions;
    const [least] = version?.locations ?? [];
    if (!version || !least) throw new Error("the tally kept no location");
    // One path more than the bound cuts the least one, which then comes again.
    const more = { ...least, frames: OTHER, stallMs: 60 + paths };
    version.stalls += 1;
    version.stallMs += more.stallMs;
    version.cpuMs += more.cpuMs;
    version.locations.push(more, least);
    writeFileSync(path, JSON.stringify(saved));
    const next = new FreezeTally(path, NEXT);
    expect(await next.takeEarlier()).toEqual([]);
    next.stop();
  });

  // INF-10149, the captain's pick: written whole on the main thread every
  // minute, alpha.131's 8 MB tally held it up to 120 ms on an efficiency core.
  it("leaves the main thread out of writing the tally: its own thread writes each minute's whole file", () => {
    const path = join(scratchDir("infinitary-freeze-tally-thread-"), "freeze-tally.json");
    const serialized = vi.spyOn(JSON, "stringify");
    try {
      const tally = new FreezeTally(path, OLD, build(OLD));
      tally.startRun();
      tally.ran(60_000);
      tally.add(stall(0, FEED, 180));
      tally.flush();
      tally.stop();
      expect(
        serialized.mock.calls.filter(
          ([value]) => typeof value === "object" && value !== null && "versions" in value,
        ),
      ).toEqual([]);
    } finally {
      serialized.mockRestore();
    }
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
      versions: [{ version: OLD, runs: 1, runningMs: 60_000, stalls: 1, stallMs: 180 }],
    });
  });
});
