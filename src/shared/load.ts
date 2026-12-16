import { z } from "zod";
import { formatNumber } from "./i18n/format.ts";
import * as m from "./i18n/messages.generated.ts";

/** INF-1621 / MIKO-167: a hold's resolved demand, declared by the caller or suggested from past whole-tree peaks of a named kind. */
export const loadDemandSchema = z.object({
  cpu: z.number().finite().positive(),
  memoryBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export type LoadDemand = z.infer<typeof loadDemandSchema>;

/**
 * Longest heavy-run kind label accepted across the task channel and load orders.
 * Keeps kind labels short identifiers, never command lines.
 */
export const LOAD_KIND_MAX = 64;
/** A heavy run's kind label: lowercase letters, digits, dots, underscores and hyphens, never command text. */
export const loadKindSchema = z
  .string()
  .min(1)
  .max(LOAD_KIND_MAX)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);
export type LoadKind = z.infer<typeof loadKindSchema>;

/** What a whole-tree peak reading rested on; absent on runs recorded before whole-tree measurement. */
export const LOAD_PEAK_BASES = ["proportional", "estimate"] as const;
export const loadPeakBasisSchema = z.enum(LOAD_PEAK_BASES);
export type LoadPeakBasis = z.infer<typeof loadPeakBasisSchema>;

/** Where a heavy run's memory ask came from. */
export const LOAD_ASK_SOURCES = ["declared", "suggested"] as const;
export const loadAskSourceSchema = z.enum(LOAD_ASK_SOURCES);
export type LoadAskSource = z.infer<typeof loadAskSourceSchema>;

/** A learned memory suggestion for one project, kind and operating system. */
export const loadSuggestionSchema = z.object({
  memoryBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  runs: z.number().int().positive(),
});
export type LoadSuggestion = z.infer<typeof loadSuggestionSchema>;

/** Normalizes device system names (`macos`, `windows`) and Node platform names (`darwin`, `win32`) to one OS key. */
export function normalizeLoadOs(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const lower = value.toLowerCase();
  if (lower === "macos" || lower === "darwin") return "darwin";
  if (lower === "windows" || lower === "win32") return "win32";
  if (lower === "linux") return "linux";
  return lower;
}

/**
 * A task's priority as its record keeps it: 0 urgent, 1 high, 2 normal, 3 low.
 * The heavy-run line starts waiting runs by it, then by the memory their task
 * holds, then by join time.
 */
export const loadPrioritySchema = z.number().int().min(0).max(3);
/** The priority of a task the line knows nothing about, and of every task an older home names none for. */
export const NORMAL_PRIORITY = 2;
/** A reader's answer as the line ranks it: anything but a whole number from 0 to 3 reads as normal. */
export function loadPriority(value: unknown): number {
  return loadPrioritySchema.safeParse(value).success ? (value as number) : NORMAL_PRIORITY;
}

export const loadRunSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string().min(1),
  demand: loadDemandSchema,
  state: z.enum(["waiting", "running"]),
  ahead: z.number().int().nonnegative(),
  /** Its task's priority when it is not normal (2); absent from an older computer. */
  priority: loadPrioritySchema.optional(),
  reason: z.enum(["line", "capacity", "pressure", "unavailable"]).optional(),
  /** First in line and waiting for room: what the line had to give when it last compared. */
  free: z
    .object({
      cpu: z.number().finite().nonnegative(),
      memoryBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    })
    .optional(),
  /**
   * Milliseconds since the run joined the line, read on the computer that owns
   * the line from its own saved join time, so no two computers' clocks are compared.
   */
  ageMs: z.number().int().nonnegative().optional(),
  /** Time since admission, absent when a running hold has no recorded admission time. */
  runningMs: z.number().int().nonnegative().optional(),
  /**
   * A running run's quiet stretch: milliseconds over which its processes used
   * almost no processor (`QUIET_CPU`), read on the computer that owns the line;
   * absent until its processes have been seen working, when their processor time
   * could not be read, and from an older computer.
   */
  quietMs: z.number().int().nonnegative().optional(),
  /**
   * A running run whose program has ended while processes it left live on in its
   * group, keeping it in the line: how many the newest process table listed. Its
   * reservation is then only what they use, and its task's cancel stops them.
   * Absent while its program runs, and from an older computer (`load-processes-left.md`).
   */
  processesLeft: z.number().int().positive().optional(),
});
export type LoadRun = z.infer<typeof loadRunSchema>;
export const loadSnapshotSchema = z.object({ runs: z.array(loadRunSchema) });
export type LoadSnapshot = z.infer<typeof loadSnapshotSchema>;
/**
 * What tells one snapshot's runs from another's, leaving out each run's age,
 * quiet stretch and the room its line last compared: they move on every reading, so a
 * change here means the runs moved. The room still reaches the task record
 * through the two-second resource feed, which sends every reading.
 */
export function loadRunsKey(runs: readonly LoadRun[]): string {
  return JSON.stringify(
    runs.map(({ ageMs: _age, runningMs: _running, quietMs: _quiet, free: _free, ...run }) => run),
  );
}
/** Unknown retains last-known runs, explicitly stale, rather than implying they ended. */
export const computerLoadReadingSchema = loadSnapshotSchema.extend({
  status: z.enum(["fresh", "unknown"]),
});
export type ComputerLoadReading = z.infer<typeof computerLoadReadingSchema>;

/**
 * How a declared run left its line (docs/heavy-runs.md, "A run that ended"):
 * `released` when its group ended after its wrapper was told to start it,
 * `cancelled` when its task cancelled it, `left` when it left before its
 * wrapper was told to start it (its caller or group ended, or its task moved,
 * while it waited or before its wrapper collected its admission), `lapsed`
 * when it left while its admission had lapsed uncollected, and `refused` when
 * it could never fit its computer.
 */
export const LOAD_ENDINGS = ["released", "cancelled", "left", "lapsed", "refused"] as const;
export type LoadEnding = (typeof LOAD_ENDINGS)[number];

const wholeSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * A run that left its line, as the computer that owns the line answers it to
 * the home (`load-ended-runs.md`). Every time is a length on that computer's
 * own clock, read when it answers, so no two computers' clocks are compared:
 * the home places the run on its own clock from when the answer arrived.
 * It names no command, arguments, environment or process.
 */
export const loadEndedRunSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string().min(1),
  how: z.enum(LOAD_ENDINGS),
  demand: loadDemandSchema,
  /** Optional kind label named by the run; never command text. */
  kind: loadKindSchema.optional(),
  /** Operating system of the computer whose line ran it (`darwin`, `linux`, `win32`). */
  os: z.string().min(1).optional(),
  /** What the whole-tree peak rested on; absent before whole-tree measurement or when unmeasured. */
  peakBasis: loadPeakBasisSchema.optional(),
  /** The highest summed resident memory its readings measured while it ran; absent when none did. */
  peakBytes: wholeSchema.optional(),
  /** How many readings measured it running; 0 when none did. */
  readings: z.number().int().nonnegative(),
  /** Milliseconds since it left the line. */
  endedAgoMs: wholeSchema,
  /** From joining the line to its admission or, when its wrapper was never told to start it, to its end; absent when its join time was never saved. */
  waitedMs: wholeSchema.optional(),
  /** From its admission to its end; absent when its wrapper was never told to start it or its admission time was never saved. */
  ranMs: wholeSchema.optional(),
});
export type LoadEndedRun = z.infer<typeof loadEndedRunSchema>;

export { LOAD_COMMAND } from "./loadCommand.ts";
export const LOAD_ORDER = "inf:computer:load";
/**
 * The authenticated home carries only overrides already recorded on its tasks,
 * the tasks whose move off that computer waits (`load-moving.md`), and the
 * priority of each of that computer's tasks not at normal (2), by task id
 * (`load-priorities.md`). An older computer reads past `priorities` and keeps
 * arrival order; an older home sends none, so every task there reads as normal.
 * Each answer also carries the runs that left that line since the home last
 * kept them, and the next order names the ones the home kept (`load-ended-runs.md`).
 */
export const loadOrders = {
  [LOAD_ORDER]: {
    effect: "write",
    request: z.tuple([
      z.object({
        overrides: z.array(z.string().min(1)),
        moving: z.array(z.string().min(1)).optional(),
        priorities: z.record(z.string().min(1), loadPrioritySchema).optional(),
        /**
         * The ended runs the home kept from that computer's earlier answers
         * (`load-ended-runs.md`), which it then stops answering.
         */
        endedKept: z.array(z.string().uuid()).optional(),
        /**
         * Learned memory suggestions for this computer's operating system, keyed by
         * project id and kind label (`load-learned-asks.md`).
         */
        suggestions: z
          .record(z.string().min(1), z.record(loadKindSchema, loadSuggestionSchema))
          .optional(),
        /** Project id of each live task placed on this computer, so it resolves suggestions by kind. */
        taskProjects: z.record(z.string().min(1), z.string().min(1)).optional(),
      }),
    ]),
    response: loadSnapshotSchema.extend({
      /**
       * Runs that left this computer's line and that no order has named kept
       * yet; an older home reads past them, and an older computer sends none.
       */
      ended: z.array(loadEndedRunSchema).optional(),
      /** Operating system of this computer (`darwin`, `linux`, `win32`), so the home sends matching suggestions. */
      os: z.string().min(1).optional(),
    }),
  },
} as const;

/** Reservations and observed Use have different names: a hold is not measured memory. */
export function loadRunWords(run: LoadRun, computer: string): string {
  const demand = `${run.demand.cpu} ${run.demand.cpu === 1 ? "processor" : "processors"} · ${(run.demand.memoryBytes / 1024 ** 3).toFixed(2)} GB declared`;
  if (run.state === "running")
    return run.processesLeft
      ? `${m.uiTaskResourceRunProgramEnded({ computer, processes: run.processesLeft })} · ${demand}`
      : `Running on ${computer} · ${demand}`;
  const reason =
    run.reason === "pressure"
      ? "memory pressure"
      : run.reason === "unavailable"
        ? "readings unavailable"
        : run.reason === "capacity" && run.free
          ? m.uiTaskResourceRunFree({
              processors: run.free.cpu,
              memory: formatNumber(run.free.memoryBytes / 1024 ** 3, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              }),
            })
          : `${run.ahead} ahead`;
  const waited = run.ageMs === undefined ? undefined : loadWaitedWords(run.ageMs);
  const priority = loadPriorityWords(run.priority);
  return `Waiting in line to run on ${computer} · ${priority ? `${priority} · ` : ""}${waited ? `${waited} · ` : ""}${reason} · ${demand}`;
}

/** A waiting run's task priority, which ranks it in its line, in words; none for normal (2). */
export function loadPriorityWords(priority: number | undefined): string | undefined {
  return priority === 0
    ? m.uiTaskResourceRunUrgent()
    : priority === 1
      ? m.uiTaskResourceRunHigh()
      : priority === 3
        ? m.uiTaskResourceRunLow()
        : undefined;
}

/** How long a run has waited in its line, in whole minutes counted down. */
export function loadWaitedWords(ageMs: number): string {
  const minutes = Math.floor(ageMs / 60_000);
  return minutes < 1
    ? m.uiTaskResourceRunWaitedUnderMinute()
    : m.uiTaskResourceRunWaited({ minutes });
}
