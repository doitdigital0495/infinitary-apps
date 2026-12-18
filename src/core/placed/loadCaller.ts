import type { Held } from "./loadRunCalls";
import type { ProcessReading } from "./processResources";

/** The operating system's first process adopts a wrapper whose caller ended. */
export const ADOPTER_PID = 1;
// i18n-exempt: a journal line for reading later, never shown in the window
export const CALLER_ENDED_WHY = "its caller ended";

export type CallerPair = {
  caller?: { pid: number; started: string };
  outerCaller?: { pid: number; started: string };
};

/**
 * Resolves the waiting wrapper's immediate caller (`row.parent` or Windows'
 * named caller) and, when alive, the parent of that caller (`outerCaller`, such
 * as the outer shell that invoked `infinitary-load-axi run`).
 */
export function resolveCallers(
  row: ProcessReading,
  byPid: ReadonlyMap<number, ProcessReading>,
  namedCaller?: number,
): CallerPair {
  // Only a leader with no parent the system can name takes the caller the wrapper names.
  const named =
    row.parent === 0 && Number.isSafeInteger(namedCaller) && (namedCaller ?? 0) > 0
      ? byPid.get(namedCaller ?? 0)
      : undefined;
  const parentRow = row.parent === ADOPTER_PID ? undefined : (byPid.get(row.parent) ?? named);
  const caller =
    parentRow && !parentRow.exited ? { pid: parentRow.pid, started: parentRow.started } : undefined;
  const grandParentRow =
    parentRow && parentRow.parent !== ADOPTER_PID && parentRow.parent !== 0
      ? byPid.get(parentRow.parent)
      : undefined;
  const outerCaller =
    grandParentRow && !grandParentRow.exited
      ? { pid: grandParentRow.pid, started: grandParentRow.started }
      : undefined;
  return {
    ...(caller ? { caller } : {}),
    ...(outerCaller ? { outerCaller } : {}),
  };
}

/**
 * A waiter only: the recorded caller or outer caller ended, or the wrapper or
 * caller now has another parent. A leader with no parent the system can name
 * (Windows) keeps the caller its wrapper named, and leaves when that program ends.
 */
export function isCallerGone(held: Held, byPid: ReadonlyMap<number, ProcessReading>): boolean {
  if (held.state !== "waiting" || !held.caller) return false;
  const leader = byPid.get(held.pid);
  if (!leader || leader.started !== held.started) return false;
  const caller = byPid.get(held.caller.pid);
  if (
    (leader.parent !== 0 && leader.parent !== held.caller.pid) ||
    !caller ||
    caller.started !== held.caller.started ||
    caller.exited === true
  )
    return true;
  if (!held.outerCaller) return false;
  const outer = byPid.get(held.outerCaller.pid);
  return (
    (caller.parent !== 0 && caller.parent !== held.outerCaller.pid) ||
    !outer ||
    outer.started !== held.outerCaller.started ||
    outer.exited === true
  );
}
