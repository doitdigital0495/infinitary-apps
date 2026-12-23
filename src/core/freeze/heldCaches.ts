import type { SessionRecordStore } from "../storage/sessionRecordStore";
import { heldBytes } from "./heldBytes";

/** The caches the memory reading sizes (docs/freeze-recorder.md, "The caches"). */
export const HELD_CACHE_NAMES = [
  "firstmateTranscripts",
  "crewTranscripts",
  "followedSessions",
  "builtTranscripts",
  "observeSessions",
  "piSessions",
] as const;
export type HeldCacheName = (typeof HELD_CACHE_NAMES)[number];

/**
 * What the app holds now: for each cache one root per session, copy or
 * transcript in it, and the task board's row count. Gathering it must load and
 * rebuild nothing: it reads only what is already in memory.
 */
export type HeldCaches = {
  caches: Partial<Record<HeldCacheName, readonly unknown[]>>;
  boardRows?: number;
};

export type CacheSizes = Partial<Record<HeldCacheName, { count: number; bytes: number }>>;

/** The ids and places the stores hold of their transcript copies, the first mate's record dir apart from the crew's. */
export function heldTranscriptCopies(
  stores: ReadonlyMap<string, SessionRecordStore>,
  firstmateDir: string,
): { firstmateTranscripts: unknown[]; crewTranscripts: unknown[] } {
  const firstmateTranscripts: unknown[] = [];
  const crewTranscripts: unknown[] = [];
  for (const [dir, store] of stores) {
    (dir === firstmateDir ? firstmateTranscripts : crewTranscripts).push(...store.heldEntries());
  }
  return { firstmateTranscripts, crewTranscripts };
}

/** Each held cache's count and size, sized one after another in slices (`heldBytes`). */
export async function cacheSizes(held: HeldCaches["caches"]): Promise<CacheSizes> {
  const sizes: CacheSizes = {};
  for (const name of HELD_CACHE_NAMES) {
    const roots = held[name];
    if (roots) sizes[name] = { count: roots.length, bytes: await heldBytes(roots) };
  }
  return sizes;
}
