/**
 * An automation run that waited out an outage (docs/automation.md,
 * "Deliveries"): it was caught up after the app was closed, had occurrences
 * folded into it while it waited, or waited as long as the first mate's
 * still-down wake takes to fire (`docs/inbox.md`, "The honest retry"). Such a
 * run gets a first mate turn of its own and stays open until that turn acts.
 */
export const OUTAGE_WAIT_MS = 15 * 60_000;

/** How many turns may read an outage run and do nothing before it settles, as left undone, in its history. */
export const OUTAGE_RUN_TURNS = 3;

export function waitedOutOutage(
  run: { catchUp: boolean; missed: number; waited?: boolean },
  waitedMs: number,
): boolean {
  return run.catchUp || run.missed > 0 || run.waited === true || waitedMs >= OUTAGE_WAIT_MS;
}
