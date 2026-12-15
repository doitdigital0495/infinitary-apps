import type { ProcessReading } from "./processResources";

/** A Mac's lstart stamp counts whole seconds, so a birth reads up to one second early. */
const BIRTH_PRECISION_MS = 1000;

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
        if (
          parent.bornMs !== undefined &&
          at.bornMs !== undefined &&
          parent.bornMs - BIRTH_PRECISION_MS > at.bornMs
        )
          break;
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
    this.remembered = new Map(
      rows.flatMap((row) => {
        const id = owners.get(row.pid);
        return id ? [[row.pid, { started: row.started, id }] as const] : [];
      }),
    );
    return owners;
  }
}

/**
 * Each run's resident memory with shared memory counted once where the table says how much
 * each program shares (Linux's statm): what each program holds alone, plus the largest
 * shared part among them, since programs of one database share its one block of memory.
 * Without that figure a program's whole resident memory counts.
 */
export function runMemory(
  rows: readonly ProcessReading[],
  owners: ReadonlyMap<number, string>,
): Map<string, number> {
  const own = new Map<string, number>();
  const shared = new Map<string, number>();
  for (const row of rows) {
    const id = owners.get(row.pid);
    if (!id) continue;
    const common = Math.min(row.sharedBytes ?? 0, row.residentBytes);
    own.set(id, (own.get(id) ?? 0) + row.residentBytes - common);
    shared.set(id, Math.max(shared.get(id) ?? 0, common));
  }
  return new Map([...own].map(([id, bytes]) => [id, bytes + (shared.get(id) ?? 0)]));
}
