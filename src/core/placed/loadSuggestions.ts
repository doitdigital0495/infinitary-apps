import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  type LoadEnding,
  type LoadPeakBasis,
  type LoadSuggestion,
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
 * - Cancelled runs can raise the suggestion (through the combined last-20 window or
 *   an overrun) but never lower it below the completed-only base.
 * - Any run in the last-20 window whose measured peak passed its ask (`peakBytes > askBytes`)
 *   raises the suggestion at once to at least `peakBytes * 1.25`.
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

  const baseBytes = suggestionWithHeadroom(
    percentile95(completedWindow.map((run) => run.peakBytes)),
  );
  const allWindow = eligible.slice(-SUGGESTION_WINDOW_MAX);
  const withCancelledBytes = suggestionWithHeadroom(
    percentile95(allWindow.map((run) => run.peakBytes)),
  );

  let overrunFloor = 0;
  for (const run of allWindow) {
    if (run.peakBytes > run.askBytes) {
      overrunFloor = Math.max(overrunFloor, suggestionWithHeadroom(run.peakBytes));
    }
  }

  const rawBytes = Math.max(baseBytes, withCancelledBytes, overrunFloor);
  return {
    memoryBytes: capSuggestionBytes(rawBytes, maxMemoryBytes),
    runs: completedWindow.length,
  };
}

/**
 * The home's in-memory index of learned heavy-run suggestions, keyed by
 * `(project, kind, os)`. Seeded from kept heavy-run events on startup and
 * updated as new ended runs arrive.
 */
export class LoadSuggestionBook {
  private readonly buckets = new Map<string, { runs: EligibleRun[]; ids: Set<string> }>();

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
    bucket.ids.add(normalized.id);
    bucket.runs.push(normalized);
    // Keep chronological order even if runs from two computers arrive slightly out of order.
    const previous = bucket.runs[bucket.runs.length - 2];
    if (previous && previous.ended > normalized.ended) {
      bucket.runs.sort((a, b) => a.ended - b.ended);
    }
    // Bound memory per bucket while preserving the last 20 completed runs even amid many cancels.
    if (bucket.runs.length > SUGGESTION_WINDOW_MAX * 4) {
      const completed = bucket.runs.filter((r) => r.how === "released");
      const cutoff =
        completed.length > SUGGESTION_WINDOW_MAX
          ? (completed[completed.length - SUGGESTION_WINDOW_MAX]?.ended ?? 0)
          : 0;
      const kept = bucket.runs.filter((r) => r.ended >= cutoff).slice(-SUGGESTION_WINDOW_MAX * 2);
      bucket.runs = kept;
      bucket.ids = new Set(kept.map((r) => r.id));
    }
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
      // Merge live task mappings so a briefly missing task keeps its last known project while offline.
      const merged = { ...this.taskProjects, ...taskProjects };
      if (JSON.stringify(merged) !== JSON.stringify(this.taskProjects)) {
        this.taskProjects = merged;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  get(taskId: string, kind: string): LoadSuggestion | undefined {
    const project = this.taskProjects[taskId];
    if (!project) return undefined;
    return this.suggestions[project]?.[kind];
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
