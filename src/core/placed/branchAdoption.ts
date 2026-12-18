import type { TaskService } from "../tasks/taskService";

type AdoptionEntry = {
  deviceId: string;
  from: string;
  stamp: string;
  confirmed: Set<string>;
  unknown: Set<string>;
};

export type BranchAdoptionState =
  | { kind: "none" }
  | { kind: "confirmed"; token: AdoptionEntry }
  | { kind: "unknown"; token: AdoptionEntry };

/**
 * Tracks rebuild/restore mark moves on placed computers for `PlacedCopies`:
 * `confirmed` holds rebuilt branches the computer confirmed taking the task's
 * mark (so `bringBranchHome` pins `from` by name until `moveOwnBranch`, a
 * matching `restore`, retirement or a committed computer move completes), and
 * `unknown` holds attempts whose adopt/restore order threw without confirming
 * the worker's binding (so `bringBranchHome` leaves the last good ref and
 * checkpoint untouched).
 */
export class BranchAdoption {
  private readonly entries = new Map<string, AdoptionEntry>();

  constructor(private readonly tasks: TaskService) {}

  /**
   * Identifies the task's current committed placement on `deviceId`: only a
   * committed computer move (recording `phase: "retiring"`) or a new start
   * placement advances it, never an unfinished move attempt.
   */
  stamp(taskId: string, deviceId: string): string {
    const record = this.tasks.get(taskId);
    const committedMoves = this.tasks
      .timeline(taskId)
      .filter(
        (event) =>
          (event.data as { computerMove?: { phase?: unknown } } | null)?.computerMove?.phase ===
          "retiring",
      ).length;
    return `${deviceId}:${record?.placement?.snapshot.orderId ?? ""}:${committedMoves}`;
  }

  stateFor(
    taskId: string,
    deviceId: string,
    ownBranch: string,
    stamp: string,
  ): BranchAdoptionState {
    const entry = this.entries.get(taskId);
    if (!entry) return { kind: "none" };
    if (entry.deviceId !== deviceId || entry.from !== ownBranch || entry.stamp !== stamp) {
      this.entries.delete(taskId);
      return { kind: "none" };
    }
    if (entry.unknown.size > 0) return { kind: "unknown", token: entry };
    if (entry.confirmed.size > 0) return { kind: "confirmed", token: entry };
    return { kind: "none" };
  }

  recordAdopt(taskId: string, deviceId: string, from: string, to: string, stamp: string): void {
    const entry = this.entryFor(taskId, deviceId, from, stamp);
    entry.unknown.delete(to);
    entry.confirmed.add(to);
  }

  recordAdoptUnknown(
    taskId: string,
    deviceId: string,
    from: string,
    to: string,
    stamp: string,
  ): void {
    const entry = this.entryFor(taskId, deviceId, from, stamp);
    if (!entry.confirmed.has(to)) entry.unknown.add(to);
  }

  recordRestore(taskId: string, deviceId: string, from: string, to: string, stamp: string): void {
    const entry = this.entries.get(taskId);
    if (!entry || entry.deviceId !== deviceId || entry.from !== to || entry.stamp !== stamp) return;
    entry.confirmed.delete(from);
    entry.unknown.delete(from);
    if (entry.confirmed.size === 0 && entry.unknown.size === 0) this.entries.delete(taskId);
  }

  recordRestoreUnknown(
    taskId: string,
    deviceId: string,
    from: string,
    to: string,
    stamp: string,
  ): void {
    const entry = this.entries.get(taskId);
    if (!entry || entry.deviceId !== deviceId || entry.from !== to || entry.stamp !== stamp) return;
    if (entry.confirmed.delete(from)) entry.unknown.add(from);
  }

  clearToken(taskId: string, token: AdoptionEntry): void {
    if (this.entries.get(taskId) === token) this.entries.delete(taskId);
  }

  clearIfMovedOff(taskId: string, deviceId: string): void {
    const entry = this.entries.get(taskId);
    if (entry && entry.deviceId === deviceId && this.tasks.get(taskId)?.deviceId !== deviceId)
      this.entries.delete(taskId);
  }

  delete(taskId: string): void {
    this.entries.delete(taskId);
  }

  private entryFor(taskId: string, deviceId: string, from: string, stamp: string): AdoptionEntry {
    const existing = this.entries.get(taskId);
    if (
      existing &&
      existing.deviceId === deviceId &&
      existing.from === from &&
      existing.stamp === stamp
    )
      return existing;
    const created: AdoptionEntry = {
      deviceId,
      from,
      stamp,
      confirmed: new Set(),
      unknown: new Set(),
    };
    this.entries.set(taskId, created);
    return created;
  }
}
