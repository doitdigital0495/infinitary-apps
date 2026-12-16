import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  type LoadAskSource,
  type LoadDemand,
  type LoadEnding,
  type LoadPeakBasis,
  type LoadSuggestion,
  loadDemandSchema,
  loadKindSchema,
  loadSuggestionSchema,
  normalizeLoadOs,
} from "@shared/load";
import { z } from "zod";

const MIB = 1024 ** 2;

/** Minimum completed whole-tree runs of a (project, kind, os) before a suggestion replaces the caller's number. */
export const SUGGESTION_MIN_RUNS = 5;
/** Maximum recent measured runs kept in the sliding window for the 95th percentile. */
export const SUGGESTION_WINDOW_MAX = 20;
/** Percentile of the sliding window used for learned suggestions. */
export const SUGGESTION_PERCENTILE = 0.95;
/** Headroom multiplier (+25%) applied above the 95th percentile and overrun peaks. */
export const SUGGESTION_HEADROOM = 1.25;
/** File beside a line's saved holds where a computer caches its last received suggestions for offline use. */
export const SUGGESTIONS_FILE = "suggestions.json";

/** One historical heavy run as the suggestion engine reads it. */
export type SuggestionRun = {
  id: string;
  project: string;
  kind: string;
  os: string;
  how: LoadEnding;
  askBytes: number;
  peakBytes?: number;
  readings: number;
  peakBasis?: LoadPeakBasis;
  ended: number;
};

/** Rounds `peakBytes * 1.25` up to whole MiB in bytes. */
export function suggestionWithHeadroom(peakBytes: number): number {
  return Math.ceil((peakBytes * SUGGESTION_HEADROOM) / MIB) * MIB;
}

/** Caps a suggestion to the most memory a computer can give one run (whole MiB floored). */
export function capSuggestionBytes(memoryBytes: number, maxMemoryBytes?: number): number {
  if (maxMemoryBytes === undefined || !Number.isFinite(maxMemoryBytes) || maxMemoryBytes <= 0)
    return memoryBytes;
  const maxMibBytes = Math.floor(maxMemoryBytes / MIB) * MIB;
  if (maxMibBytes <= 0) return memoryBytes;
  return Math.min(memoryBytes, maxMibBytes);
}

/** Nearest-rank 95th percentile of a non-empty list of positive byte counts. */
export function percentile95(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * SUGGESTION_PERCENTILE) - 1),
  );
  return sorted[index] ?? 0;
}

type EligibleRun = SuggestionRun & { peakBytes: number; peakBasis: LoadPeakBasis };

/**
 * Whether a recorded run qualifies for learned memory suggestions:
 * - measured after whole-tree peak measurement (`peakBasis` present),
 * - positive peak from at least one reading,
 * - actually ran (`released` or `cancelled`).
 */
export function isEligibleSuggestionRun(run: SuggestionRun): run is EligibleRun {
  return (
    run.peakBasis !== undefined &&
    run.peakBytes !== undefined &&
    run.peakBytes > 0 &&
    run.readings > 0 &&
    (run.how === "released" || run.how === "cancelled")
  );
}

/**
 * Computes the suggested memory ask for one `(project, kind, os)` from its
 * chronologically ordered runs:
 * - Only whole-tree measured runs (`peakBasis` present) count.
 * - Requires at least `SUGGESTION_MIN_RUNS` (5) completed (`released`) runs;
 *   with fewer than 5, returns undefined so the project's or crewmate's number stands.
 * - Base suggestion is the 95th percentile of the last `SUGGESTION_WINDOW_MAX` (20)
 *   completed peaks plus 25%.
 * - Cancelled runs at or after the oldest run in the completed window can raise the
 *   suggestion (via a high peak above the completed p95 or an overrun) and age out
 *   only as completed runs advance; low cancellations never lower the suggestion or
 *   evict completed runs or prior overruns.
 * - Any completed run in the last-20 completed window, or any cancelled run in that
 *   same span, whose measured peak passed its ask (`peakBytes > askBytes`) raises the
 *   next suggestion at once to at least `peakBytes * 1.25`.
 * - Optionally capped to `maxMemoryBytes` so no suggestion exceeds what the computer can give.
 */
export function computeSuggestion(
  runs: readonly SuggestionRun[],
  maxMemoryBytes?: number,
): LoadSuggestion | undefined {
  const eligible = runs.filter(isEligibleSuggestionRun);
  const completed = eligible.filter((run) => run.how === "released");
  const completedWindow = completed.slice(-SUGGESTION_WINDOW_MAX);
  if (completedWindow.length < SUGGESTION_MIN_RUNS) return undefined;

  const completedPeaks = completedWindow.map((run) => run.peakBytes);
  const completedP95 = percentile95(completedPeaks);
  const baseBytes = suggestionWithHeadroom(completedP95);

  const windowStart = completedWindow[0]?.ended ?? 0;
  const recentCancelled = eligible.filter(
    (run) => run.how === "cancelled" && run.ended >= windowStart,
  );
  // Raise-only cancellation floor: a cancelled run at or after the completed window start
  // can raise the suggestion to peak * 1.25 and ages out only as completed runs advance,
  // never lowering the suggestion regardless of how many lower cancellations arrive.
  let cancelFloor = 0;
  for (const run of recentCancelled) {
    cancelFloor = Math.max(cancelFloor, suggestionWithHeadroom(run.peakBytes));
  }

  let overrunFloor = 0;
  for (const run of completedWindow) {
    if (run.peakBytes > run.askBytes) {
      overrunFloor = Math.max(overrunFloor, suggestionWithHeadroom(run.peakBytes));
    }
  }

  const rawBytes = Math.max(baseBytes, cancelFloor, overrunFloor);
  return {
    memoryBytes: capSuggestionBytes(rawBytes, maxMemoryBytes),
    runs: completedWindow.length,
  };
}

/**
 * Bounds memory per bucket without evicting the last 20 completed runs or any
 * cancellation peak that could still set the raise-only floor: keeps the reverse-chronological
 * suffix-maximum envelope of cancellations (by whole-MiB headroom) at or after `cutoff`,
 * capped to at most 2 * SUGGESTION_WINDOW_MAX entries while always keeping the overall max.
 */
function compactBucketRuns(runs: readonly EligibleRun[]): {
  runs: EligibleRun[];
  hasDropped: boolean;
} {
  const completed = runs.filter((r) => r.how === "released").slice(-SUGGESTION_WINDOW_MAX);
  const cutoff = completed[0]?.ended ?? 0;
  const envelope: EligibleRun[] = [];
  let maxLaterFloor = -1;
  let droppedEarlier = false;
  for (let i = runs.length - 1; i >= 0; i--) {
    const entry = runs[i];
    if (entry?.how !== "cancelled") continue;
    if (entry.ended < cutoff) {
      droppedEarlier = true;
      continue;
    }
    const floor = suggestionWithHeadroom(entry.peakBytes);
    if (floor > maxLaterFloor) {
      envelope.push(entry);
      maxLaterFloor = floor;
    }
  }
  const maxEnvelope = SUGGESTION_WINDOW_MAX * 2;
  const peakMax = envelope[envelope.length - 1];
  const truncated = envelope.length > maxEnvelope && peakMax !== undefined;
  const boundedEnvelope = truncated ? [...envelope.slice(0, maxEnvelope - 1), peakMax] : envelope;
  return {
    runs: [...completed, ...boundedEnvelope].sort((a, b) => a.ended - b.ended),
    hasDropped: truncated || (completed.length < SUGGESTION_WINDOW_MAX && droppedEarlier),
  };
}

export type ReloadSuggestionBucket = (
  project: string,
  kind: string,
  os: string,
  sinceEndedMs: number,
) => readonly SuggestionRun[];

/**
 * The home's in-memory index of learned heavy-run suggestions, keyed by
 * `(project, kind, os)`. Seeded from kept heavy-run events on startup and
 * updated as new ended runs arrive.
 */
export class LoadSuggestionBook {
  private readonly buckets = new Map<
    string,
    { runs: EligibleRun[]; ids: Set<string>; hasDroppedCancellations?: boolean }
  >();

  constructor(private readonly reloadBucket?: ReloadSuggestionBucket) {}

  /**
   * Seeds the index from a batch of kept runs (e.g. startup from SQLite), determining each
   * bucket's final completed-window cutoff before compacting its cancellation envelope once
   * so startup matches live state without triggering mid-bootstrap reloads.
   */
  seed(runs: readonly SuggestionRun[]): void {
    const grouped = new Map<string, { runs: EligibleRun[]; ids: Set<string> }>();
    for (const run of runs) {
      const os = normalizeLoadOs(run.os);
      if (!run.project || !run.kind || !os) continue;
      const normalized: SuggestionRun = { ...run, os };
      if (!isEligibleSuggestionRun(normalized)) continue;
      const key = `${normalized.project}\0${normalized.kind}\0${normalized.os}`;
      let group = grouped.get(key);
      if (!group) {
        group = { runs: [], ids: new Set() };
        grouped.set(key, group);
      }
      if (group.ids.has(normalized.id)) continue;
      group.ids.add(normalized.id);
      group.runs.push(normalized);
    }
    for (const [key, group] of grouped) {
      group.runs.sort((a, b) => a.ended - b.ended);
      const { runs: kept, hasDropped } = compactBucketRuns(group.runs);
      this.buckets.set(key, {
        runs: kept,
        ids: new Set(kept.map((r) => r.id)),
        hasDroppedCancellations: hasDropped,
      });
    }
  }

  /** Records one kept heavy run; ignores runs lacking project, kind, os or whole-tree peak. */
  record(run: SuggestionRun): boolean {
    const os = normalizeLoadOs(run.os);
    if (!run.project || !run.kind || !os) return false;
    const normalized: SuggestionRun = { ...run, os };
    if (!isEligibleSuggestionRun(normalized)) return false;

    const key = `${normalized.project}\0${normalized.kind}\0${normalized.os}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { runs: [], ids: new Set() };
      this.buckets.set(key, bucket);
    }
    if (bucket.ids.has(normalized.id)) return false;

    const prevCutoff =
      bucket.hasDroppedCancellations && normalized.how === "released"
        ? (bucket.runs.filter((r) => r.how === "released").slice(-SUGGESTION_WINDOW_MAX)[0]
            ?.ended ?? 0)
        : undefined;

    // Build the candidate bucket state before mutating `bucket`, so a thrown reloadBucket
    // leaves the bucket untouched and a retry of the same completion succeeds cleanly.
    let nextRuns = [...bucket.runs, normalized];
    const previous = bucket.runs[bucket.runs.length - 1];
    if (previous && previous.ended > normalized.ended) {
      nextRuns.sort((a, b) => a.ended - b.ended);
    }
    let nextDropped = bucket.hasDroppedCancellations ?? false;

    if (prevCutoff !== undefined && this.reloadBucket) {
      const nextCutoff =
        nextRuns.filter((r) => r.how === "released").slice(-SUGGESTION_WINDOW_MAX)[0]?.ended ?? 0;
      if (nextCutoff !== prevCutoff) {
        const fresh: EligibleRun[] = [];
        const seen = new Set<string>();
        for (const row of this.reloadBucket(
          normalized.project,
          normalized.kind,
          normalized.os,
          nextCutoff,
        )) {
          const rowOs = normalizeLoadOs(row.os);
          if (!row.project || !row.kind || !rowOs) continue;
          const candidate: SuggestionRun = { ...row, os: rowOs };
          if (!isEligibleSuggestionRun(candidate) || seen.has(candidate.id)) continue;
          seen.add(candidate.id);
          fresh.push(candidate);
        }
        // Keep the latest completed window even if the reloaded slice only returned runs >= nextCutoff.
        for (const existing of nextRuns) {
          if (existing.how === "released" && !seen.has(existing.id)) {
            seen.add(existing.id);
            fresh.push(existing);
          }
        }
        if (!seen.has(normalized.id)) {
          seen.add(normalized.id);
          fresh.push(normalized);
        }
        fresh.sort((a, b) => a.ended - b.ended);
        nextRuns = fresh;
        // A scoped reload only read history >= nextCutoff. While the completed window has
        // fewer than SUGGESTION_WINDOW_MAX runs and nextCutoff > 0, another delayed report
        // can still move the cutoff earlier into unread history, so retain the flag.
        const reloadedCompleted = fresh.filter((r) => r.how === "released").length;
        nextDropped = reloadedCompleted < SUGGESTION_WINDOW_MAX && nextCutoff > 0;
      }
    }

    if (nextRuns.length > SUGGESTION_WINDOW_MAX * 4) {
      const compacted = compactBucketRuns(nextRuns);
      nextRuns = compacted.runs;
      if (compacted.hasDropped) nextDropped = true;
    }

    bucket.runs = nextRuns;
    bucket.ids = new Set(nextRuns.map((r) => r.id));
    bucket.hasDroppedCancellations = nextDropped;
    return true;
  }

  /** Returns the suggestion for `(project, kind, os)`, optionally capped to the computer's max. */
  suggest(
    project: string,
    kind: string,
    os: string,
    maxMemoryBytes?: number,
  ): LoadSuggestion | undefined {
    const normalizedOs = normalizeLoadOs(os);
    if (!project || !kind || !normalizedOs) return undefined;
    const bucket = this.buckets.get(`${project}\0${kind}\0${normalizedOs}`);
    if (!bucket) return undefined;
    return computeSuggestion(bucket.runs, maxMemoryBytes);
  }

  /** Returns all active suggestions for one operating system, grouped by project and kind. */
  forOs(os: string): Record<string, Record<string, LoadSuggestion>> {
    const normalizedOs = normalizeLoadOs(os);
    if (!normalizedOs) return {};
    const out: Record<string, Record<string, LoadSuggestion>> = {};
    for (const [key, bucket] of this.buckets) {
      const [project, kind, bucketOs] = key.split("\0");
      if (bucketOs !== normalizedOs || !project || !kind) continue;
      const suggestion = computeSuggestion(bucket.runs);
      if (!suggestion) continue;
      if (!out[project]) out[project] = {};
      out[project][kind] = suggestion;
    }
    return out;
  }
}

const cachedSuggestionsSchema = z.object({
  suggestions: z
    .record(z.string().min(1), z.record(loadKindSchema, loadSuggestionSchema))
    .default({}),
  taskProjects: z.record(z.string().min(1), z.string().min(1)).default({}),
});

/**
 * A work computer's persistent cache of the last suggestions and task-to-project
 * mappings it received from its home, so `--kind` without `--memory-mib` keeps
 * working when the home is unreachable or after a restart. Best-effort save,
 * like `EndedRuns`.
 */
export class SuggestionCache {
  private suggestions: Record<string, Record<string, LoadSuggestion>> = {};
  private taskProjects: Record<string, string> = {};

  constructor(private readonly file: string) {
    const loaded = SuggestionCache.load(file);
    this.suggestions = loaded.suggestions;
    this.taskProjects = loaded.taskProjects;
  }

  update(
    suggestions?: Record<string, Record<string, LoadSuggestion>>,
    taskProjects?: Record<string, string>,
  ): void {
    let changed = false;
    if (suggestions !== undefined) {
      const next = JSON.stringify(suggestions);
      if (next !== JSON.stringify(this.suggestions)) {
        this.suggestions = suggestions;
        changed = true;
      }
    }
    if (taskProjects !== undefined) {
      // Replace with the latest complete live snapshot so closed tasks never accumulate forever;
      // when the home is unreachable, no new order arrives and this last snapshot stays intact.
      const next = JSON.stringify(taskProjects);
      if (next !== JSON.stringify(this.taskProjects)) {
        this.taskProjects = taskProjects;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  projectOf(taskId: string): string | undefined {
    return Object.hasOwn(this.taskProjects, taskId) ? this.taskProjects[taskId] : undefined;
  }

  get(taskId: string, kind: string): LoadSuggestion | undefined {
    if (!Object.hasOwn(this.taskProjects, taskId)) return undefined;
    const project = this.taskProjects[taskId];
    if (!project || !Object.hasOwn(this.suggestions, project)) return undefined;
    const byKind = this.suggestions[project];
    if (!byKind || !Object.hasOwn(byKind, kind)) return undefined;
    return byKind[kind];
  }

  private static load(file: string): {
    suggestions: Record<string, Record<string, LoadSuggestion>>;
    taskProjects: Record<string, string>;
  } {
    try {
      const parsed = cachedSuggestionsSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
      if (parsed.success) return parsed.data;
    } catch {
      // Missing or corrupt cache starts empty without blocking explicit runs.
    }
    return { suggestions: {}, taskProjects: {} };
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.new`;
      writeFileSync(
        temporary,
        JSON.stringify({ suggestions: this.suggestions, taskProjects: this.taskProjects }),
        { mode: 0o600 },
      );
      renameSync(temporary, this.file);
    } catch {
      // Kept in memory; the next update saves it again.
    }
  }
}

export type ResolvedClaimDemand =
  | {
      unavailable: true;
    }
  | {
      unavailable?: false;
      kind?: string;
      demand: LoadDemand;
      askSource: LoadAskSource;
      suggestedRuns?: number;
    };

/** Resolves a claim's demand from an existing hold, a learned suggestion, or explicit declaration. */
export function resolveClaimDemand(
  input: { demand: { cpu: number; memoryBytes?: number }; kind?: string; parent?: string },
  existing:
    | { demand: LoadDemand; kind?: string; askSource?: LoadAskSource; suggestedRuns?: number }
    | undefined,
  rawSuggest: (kind: string) => LoadSuggestion | undefined,
  mostBytes: number | undefined,
): ResolvedClaimDemand {
  const kind =
    input.kind === undefined
      ? undefined
      : (() => {
          const parsedKind = loadKindSchema.safeParse(input.kind);
          if (!parsedKind.success)
            throw new Error(
              "Kind must be a short lowercase label (letters, digits, '.', '_', '-'), never command text.",
            );
          return parsedKind.data;
        })();
  if (!Number.isFinite(input.demand?.cpu) || input.demand.cpu <= 0)
    throw new Error("Name a positive processor count for this run.");
  if (
    existing &&
    !input.parent &&
    existing.kind === kind &&
    existing.demand.cpu === input.demand.cpu &&
    (kind !== undefined || existing.demand.memoryBytes === input.demand.memoryBytes)
  ) {
    return {
      ...(kind === undefined ? {} : { kind }),
      demand: existing.demand,
      askSource: existing.askSource ?? "declared",
      ...(existing.suggestedRuns === undefined ? {} : { suggestedRuns: existing.suggestedRuns }),
    };
  }
  if (kind !== undefined) {
    const suggestion = rawSuggest(kind);
    if (suggestion) {
      if (!input.parent && mostBytes === undefined) return { unavailable: true };
      return {
        kind,
        demand: loadDemandSchema.parse({
          cpu: input.demand.cpu,
          memoryBytes: capSuggestionBytes(suggestion.memoryBytes, mostBytes),
        }),
        askSource: "suggested",
        suggestedRuns: suggestion.runs,
      };
    }
    if (input.demand.memoryBytes !== undefined) {
      return {
        kind,
        demand: loadDemandSchema.parse({
          cpu: input.demand.cpu,
          memoryBytes: input.demand.memoryBytes,
        }),
        askSource: "declared",
      };
    }
    throw new Error(
      `No learned memory suggestion exists yet for kind "${kind}" (fewer than ${SUGGESTION_MIN_RUNS} measured runs); pass --memory-mib <number> beside --kind ${kind}.`,
    );
  }
  return { demand: loadDemandSchema.parse(input.demand), askSource: "declared" };
}
