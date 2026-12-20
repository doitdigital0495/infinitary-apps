/**
 * The load line's journal, a record of what the line did for reading later: nothing reads it
 * back to decide, so a write that fails changes no admission.
 */
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { LoadDemand } from "@shared/load";
import type { PeakBasis } from "./loadRunCalls";

/** The journal keeps its newest lines within this size; the oldest half drops. */
export const JOURNAL_MAX_BYTES = 1024 * 1024;
/** The line's journal sits beside its saved holds. */
export const JOURNAL_FILE = "journal.jsonl";

/** One journal line: what the line did, to which run, and what it compared against. */
export type LoadJournalEntry = {
  at: string;
  event: "wait" | "admit" | "blocked" | "exited" | "lapse" | "release" | "refuse" | "unread";
  taskId: string;
  hold?: string;
  demand?: LoadDemand;
  /** What the line had left to give when it compared, or null without a fresh normal reading. */
  capacity?: LoadDemand | null;
  /** installed: judged against installed memory with nothing running; override: a recorded override passed it. */
  basis?: "capacity" | "installed" | "override";
  /** Blocked front's passing rule: window while smaller runs may pass (PASSING_WINDOW_MS or LARGE_MEMORY_PASSING_WINDOW_MS), closed after it. */
  passing?: "window" | "closed";
  pressure?: string;
  running?: number;
  ahead?: number;
  /** The run's task priority when it is not normal (2): 0 urgent, 1 high, 3 low. */
  priority?: number;
  /** A passing admission: the hold first in line that it started ahead of. */
  passed?: string;
  residentBytes?: number;
  /** A running hold's highest summed resident memory over the readings that measured it. */
  peakBytes?: number;
  /**
   * What the table pass that set the peak rested on: proportional when every living program of
   * the run had its figure read, estimate when some had none. Absent when no pass measured the
   * run's tree. `estimatedReadings` counts the passes that measured the tree without
   * proportional figures (one every 2 seconds, not programs); a pass with no tree measure is in
   * neither figure and not in `readings`.
   */
  peakBasis?: PeakBasis;
  estimatedReadings?: number;
  /** How many readings measured the running hold; 0 when the run ended before the first. */
  readings?: number;
  why?: string;
};

/** Diagnostic only: a failed journal write never changes admission. */
export function appendJournal(
  options: { stateFile: string; journalFile?: string },
  wallNow: () => number,
  entry: Omit<LoadJournalEntry, "at">,
): void {
  try {
    const file = options.journalFile ?? join(dirname(options.stateFile), JOURNAL_FILE);
    const at = new Date(wallNow()).toISOString();
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify({ at, ...entry })}\n`, { mode: 0o600 });
    if (statSync(file).size <= JOURNAL_MAX_BYTES) return;
    const text = readFileSync(file);
    const tail = text.subarray(text.length - JOURNAL_MAX_BYTES / 2);
    const temporary = `${file}.new`;
    writeFileSync(temporary, tail.subarray(tail.indexOf(10) + 1), { mode: 0o600 });
    renameSync(temporary, file);
  } catch {
    // The journal is a record for reading later; the line's saved holds remain the truth.
  }
}
