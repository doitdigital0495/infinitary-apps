import type { NoticeFacts } from "./noticeWakes";

/**
 * An automation run that waited out an outage (docs/automation.md,
 * "Deliveries"): it was caught up after the app was closed, had occurrences
 * folded into it while it waited, waited as long as the first mate's
 * still-down wake takes to fire (`docs/inbox.md`, "The honest retry"), or was
 * offered again after a turn did nothing about it. Such a run gets a first
 * mate turn of its own and stays open until that turn acts.
 */
export const OUTAGE_WAIT_MS = 15 * 60_000;

/** How many turns may read an outage run and do nothing before it settles as handled with that turn's closing words. */
export const OUTAGE_RUN_TURNS = 3;

export function waitedOutOutage(
  run: { catchUp: boolean; missed: number; waited?: boolean; again?: number },
  waitedMs: number,
): boolean {
  return (
    run.catchUp ||
    run.missed > 0 ||
    run.waited === true ||
    (run.again ?? 0) > 0 ||
    waitedMs >= OUTAGE_WAIT_MS
  );
}

/** Whether an inbox row is a scheduled wake for a run that waited out an outage. */
export function isOutageRow(row: { createdAt: number; facts?: NoticeFacts }, now: number): boolean {
  const facts = row.facts;
  return (
    facts?.kind === "scheduled" &&
    waitedOutOutage(
      {
        catchUp: facts.catchUp,
        missed: facts.missed ?? 0,
        waited: facts.waited,
        again: facts.again,
      },
      now - row.createdAt,
    )
  );
}
