import type { ProcessReading } from "./processResources";

const BIRTH_PRECISION_MS = 1000;

/**
 * Whether `parent` was born after `child`, so its number is a reuse and not the child's parent.
 * Linux's boot-relative ticks compare exactly; a Mac's stamps count whole seconds, so a birth reads up to one second early.
 */
function bornAfter(parent: ProcessReading, child: ProcessReading): boolean {
  if (parent.started.startsWith("linux:") && child.started.startsWith("linux:"))
    return Number(parent.started.slice(6)) > Number(child.started.slice(6));
  return (
    parent.bornMs !== undefined &&
    child.bornMs !== undefined &&
    parent.bornMs - BIRTH_PRECISION_MS > child.bornMs
  );
}

type Hold = { id: string; pid: number; started: string };

/**
 * Which held run each process belongs to, for measuring a run's memory (docs/heavy-runs.md,
 * "Asking and running"). A process belongs to one run: the first of these that names it.
 *
 * 1. Its process group is the run's group, unless the group's leader was reborn under a reused number.
 * 2. The process, under the same birth stamp, belonged to the run in an earlier reading, so a
 *    program reparented to init after its parent exited still counts, and a reused process
 *    number with a new birth stamp does not inherit the old one's run.
 * 3. A program above it in the table belongs to the run, however many programs lie between
 *    and whatever group or session each one started: a parent born after its child is a
 *    reused number, not the parent, and breaks the walk.
 */
export class RunTree {
  private remembered = new Map<number, { started: string; id: string }>();
  private departedNow = new Map<number, string>();

  /**
   * Programs of a run that has left the line and are still alive, by process number to the
   * departed run: their memory was already counted as the run's, so it is not new outside use.
   */
  departed(): ReadonlyMap<number, string> {
    return this.departedNow;
  }

  /**
   * An older table (the first of a sampling window) shows parent links a program has lost by
   * the newest one; it only adds to what is remembered and measures nothing.
   */
  seed(rows: readonly ProcessReading[], holds: readonly Hold[]): void {
    const before = this.remembered;
    this.owners(rows, holds);
    for (const [pid, kept] of before) if (!this.remembered.has(pid)) this.remembered.set(pid, kept);
  }

  owners(rows: readonly ProcessReading[], holds: readonly Hold[]): Map<number, string> {
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const ids = new Set(holds.map((hold) => hold.id));
    const owners = new Map<number, string>();
    for (const row of rows) {
      const hold = holds.find((hold) => hold.pid === row.group);
      if (!hold) continue;
      const leader = byPid.get(hold.pid);
      if (leader && leader.group === hold.pid && leader.started !== hold.started) continue;
      owners.set(row.pid, hold.id);
    }
    for (const row of rows) {
      const kept = this.remembered.get(row.pid);
      if (!owners.has(row.pid) && kept?.started === row.started && ids.has(kept.id))
        owners.set(row.pid, kept.id);
    }
    const resolved = new Map<number, string | undefined>();
    const above = (row: ProcessReading): string | undefined => {
      const seen = new Set<number>();
      const path: ProcessReading[] = [];
      let at: ProcessReading | undefined = row;
      let found: string | undefined;
      while (at && !seen.has(at.pid)) {
        const known =
          owners.get(at.pid) ?? (resolved.has(at.pid) ? resolved.get(at.pid) : undefined);
        if (known) {
          found = known;
          break;
        }
        seen.add(at.pid);
        path.push(at);
        const parent: ProcessReading | undefined = byPid.get(at.parent);
        if (!parent || parent.pid <= 1) break;
        if (bornAfter(parent, at)) break;
        at = parent;
      }
      for (const step of path) resolved.set(step.pid, found);
      return found;
    };
    for (const row of rows) {
      if (owners.has(row.pid)) continue;
      const id = above(row);
      if (id) owners.set(row.pid, id);
    }
    const departed = new Map<number, string>();
    this.remembered = new Map(
      rows.flatMap((row) => {
        const id = owners.get(row.pid);
        if (id) return [[row.pid, { started: row.started, id }] as const];
        const kept = this.remembered.get(row.pid);
        if (kept?.started !== row.started || ids.has(kept.id)) return [];
        departed.set(row.pid, kept.id);
        return [[row.pid, kept] as const];
      }),
    );
    this.departedNow = departed;
    return owners;
  }
}

/** `estimate` is the statm figure whichever one `bytes` is, so a change of basis can be told from a change of use. */
export type RunMeasure = { bytes: number; basis: "proportional" | "estimate"; estimate: number };

/**
 * Each run's memory and what it rests on. A run whose programs all have their proportional
 * memory read counts the sum, so a page several programs map counts once across them (a share
 * with programs outside the run stays divided). Any other run counts an estimate from the
 * table's statm figures for all its programs, never a mix: a mix would count the shared
 * block once in the read programs' shares and again in the unread ones' estimate. The
 * estimate is what each program holds alone plus the largest shared part among them, or whole
 * resident memory where the table has no shared figure.
 */
export function runMeasure(
  rows: readonly ProcessReading[],
  owners: ReadonlyMap<number, string>,
): Map<string, RunMeasure> {
  const sums = new Map<string, { pss: number; all: boolean; own: number; shared: number }>();
  for (const row of rows) {
    const id = owners.get(row.pid);
    if (!id) continue;
    const sum = sums.get(id) ?? { pss: 0, all: true, own: 0, shared: 0 };
    const common = Math.min(row.sharedBytes ?? 0, row.residentBytes);
    sum.pss += row.proportionalBytes ?? 0;
    sum.all &&= row.proportionalBytes !== undefined;
    sum.own += row.residentBytes - common;
    sum.shared = Math.max(sum.shared, common);
    sums.set(id, sum);
  }
  return new Map(
    [...sums].map(([id, sum]) => [
      id,
      sum.all
        ? { bytes: sum.pss, basis: "proportional" as const, estimate: sum.own + sum.shared }
        : {
            bytes: sum.own + sum.shared,
            basis: "estimate" as const,
            estimate: sum.own + sum.shared,
          },
    ]),
  );
}

export function runMemory(
  rows: readonly ProcessReading[],
  owners: ReadonlyMap<number, string>,
): Map<string, number> {
  return new Map([...runMeasure(rows, owners)].map(([id, measure]) => [id, measure.bytes]));
}
