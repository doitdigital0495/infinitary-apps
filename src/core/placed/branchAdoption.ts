import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type AppPaths, crewmatePlacedDir } from "../paths";
import type { TaskService } from "../tasks/taskService";

const adoptionFileSchema = z.object({
  deviceId: z.string().min(1),
  from: z.string().min(1),
  stamp: z.string(),
  confirmed: z.array(z.string().min(1)),
  unknown: z.array(z.string().min(1)),
});

type AdoptionEntry = {
  deviceId: string;
  from: string;
  stamp: string;
  confirmed: Set<string>;
  unknown: Set<string>;
};

export type BranchAdoptionState =
  | { kind: "none" }
  | { kind: "confirmed"; token: AdoptionEntry; stamp: string }
  | { kind: "unknown"; token: AdoptionEntry; stamp: string; unknown: readonly string[] };

const ADOPTION_FILE = "branch-adoption.json";

/**
 * Persists rebuild/restore mark moves on placed computers for `PlacedCopies`,
 * in `crewmates/<task>/placed/branch-adoption.json` beside `PlacedLedger`:
 * `confirmed` holds rebuilt branches the computer confirmed taking the task's
 * mark (so `bringBranchHome` pins `from` by name until `moveOwnBranch`, a
 * matching `restore`, retirement or a committed computer move completes), and
 * `unknown` holds attempts written ahead of sending an adopt/restore order
 * whose outcome was not confirmed (so `bringBranchHome` resolves them on a
 * reachable worker via `restore`, leaving the last good ref and checkpoint
 * untouched while unresolved, across home restarts too).
 */
export class BranchAdoption {
  /** Cached per task: `null` means checked on disk with no active entry. */
  private readonly entries = new Map<string, AdoptionEntry | null>();

  constructor(
    private readonly tasks: TaskService,
    private readonly paths: AppPaths,
    private readonly log?: (line: string) => void,
  ) {}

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

  stateFor(taskId: string, deviceId: string, ownBranch: string): BranchAdoptionState {
    const entry = this.load(taskId);
    if (!entry) return { kind: "none" };
    const stamp = this.stamp(taskId, deviceId);
    if (entry.deviceId !== deviceId || entry.from !== ownBranch || entry.stamp !== stamp) {
      this.delete(taskId);
      return { kind: "none" };
    }
    if (entry.unknown.size > 0)
      return { kind: "unknown", token: entry, stamp, unknown: [...entry.unknown] };
    if (entry.confirmed.size > 0) return { kind: "confirmed", token: entry, stamp };
    this.delete(taskId);
    return { kind: "none" };
  }

  recordAdoptPending(
    taskId: string,
    deviceId: string,
    from: string,
    to: string,
    stamp: string,
  ): void {
    const entry = this.entryFor(taskId, deviceId, from, stamp);
    if (entry.confirmed.has(to)) return;
    entry.unknown.add(to);
    this.save(taskId, entry);
  }

  recordAdopt(taskId: string, deviceId: string, from: string, to: string, stamp: string): void {
    const entry = this.entryFor(taskId, deviceId, from, stamp);
    entry.unknown.delete(to);
    entry.confirmed.add(to);
    this.save(taskId, entry);
  }

  recordRestorePending(
    taskId: string,
    deviceId: string,
    from: string,
    to: string,
    stamp: string,
  ): void {
    const entry = this.load(taskId);
    if (!entry || entry.deviceId !== deviceId || entry.from !== to || entry.stamp !== stamp) return;
    if (!entry.confirmed.delete(from)) return;
    entry.unknown.add(from);
    this.save(taskId, entry);
  }

  recordRestore(taskId: string, deviceId: string, from: string, to: string, stamp: string): void {
    const entry = this.load(taskId);
    if (!entry || entry.deviceId !== deviceId || entry.from !== to || entry.stamp !== stamp) return;
    entry.confirmed.delete(from);
    entry.unknown.delete(from);
    this.save(taskId, entry);
  }

  clearToken(taskId: string, token: AdoptionEntry): void {
    if (this.entries.get(taskId) === token) this.delete(taskId);
  }

  clearIfMovedOff(taskId: string, deviceId: string): void {
    const entry = this.load(taskId);
    if (entry && entry.deviceId === deviceId && this.tasks.get(taskId)?.deviceId !== deviceId)
      this.delete(taskId);
  }

  delete(taskId: string): void {
    this.entries.set(taskId, null);
    try {
      rmSync(this.fileOf(taskId), { force: true });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      // i18n-exempt: internal diagnostic log line, never shown to a person
      this.log?.(`could not remove ${taskId}'s obsolete branch-adoption record: ${message}`);
    }
  }

  private fileOf(taskId: string): string {
    return join(crewmatePlacedDir(this.paths, taskId), ADOPTION_FILE);
  }

  private load(taskId: string): AdoptionEntry | undefined {
    if (this.entries.has(taskId)) return this.entries.get(taskId) ?? undefined;
    const file = this.fileOf(taskId);
    if (!existsSync(file)) {
      this.entries.set(taskId, null);
      return undefined;
    }
    try {
      const parsed = adoptionFileSchema.parse(JSON.parse(readFileSync(file, "utf8")));
      const entry: AdoptionEntry = {
        deviceId: parsed.deviceId,
        from: parsed.from,
        stamp: parsed.stamp,
        confirmed: new Set(parsed.confirmed),
        unknown: new Set(parsed.unknown),
      };
      this.entries.set(taskId, entry);
      return entry;
    } catch {
      this.entries.set(taskId, null);
      return undefined;
    }
  }

  private save(taskId: string, entry: AdoptionEntry): void {
    if (entry.confirmed.size === 0 && entry.unknown.size === 0) {
      this.delete(taskId);
      return;
    }
    this.entries.set(taskId, entry);
    const dir = crewmatePlacedDir(this.paths, taskId);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, ADOPTION_FILE);
    const next = `${file}.next`;
    writeFileSync(
      next,
      `${JSON.stringify({
        deviceId: entry.deviceId,
        from: entry.from,
        stamp: entry.stamp,
        confirmed: [...entry.confirmed],
        unknown: [...entry.unknown],
      })}\n`,
    );
    renameSync(next, file);
  }

  private entryFor(taskId: string, deviceId: string, from: string, stamp: string): AdoptionEntry {
    const existing = this.load(taskId);
    if (
      existing &&
      existing.deviceId === deviceId &&
      existing.from === from &&
      existing.stamp === stamp
    )
      return existing;
    return {
      deviceId,
      from,
      stamp,
      confirmed: new Set(),
      unknown: new Set(),
    };
  }
}
