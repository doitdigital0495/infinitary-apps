import {
  closeSync,
  type Dirent,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { speaksRecordRefresh } from "@shared/contractFeatures";
import { SESSION_COPY_FROM_MAX, type WorkOrderResponse } from "@shared/work";
import { dueIn, rewriteOutsideData, textFilesUnder } from "../integrations";
import { errorText } from "../personal/errorText";
import { isStagedRecordPath } from "../session/stagingFolders";
import { claudeCallsBetween } from "../storage/sessionReader";
import type { WorkDevices } from "./workDevices";

/**
 * This Mac's copy of one task's conversation record held on a computer that
 * runs work (docs/helper.md, "The record's copy"): brought up to that
 * computer's from where each file's copy ends, one copy at a time, with live
 * copies during a turn coalesced to at most one start per second, and a
 * file that computer wrote again shorter copied whole. Staged skill folders
 * are never read or written here; if an older work computer still sends
 * them, their offsets are tracked in memory only long enough for the copy
 * to finish. A copy that fails stops the live copies until a copy that is
 * not live brings the record home (INF-4240).
 */

/** Live copies share at most one start per second; a turn's end always flushes. */
const LIVE_COPY_MS = 1_000;

/** A file of this Mac's copy, with where it ends. */
type HeldFile = { name: string; offset: number };

function scheduleCopy(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

export type RecordCopyOptions = {
  readonly task: string;
  readonly deviceId: string;
  readonly devices: WorkDevices;
  readonly now: () => number;
  /** One-shot copy delay; answers its own cancel. Tests drive it with the same clock as now. */
  readonly schedule?: (ms: number, run: () => void) => () => void;
  readonly log: (line: string) => void;
  /** The conversation is held here and not closed, so live copies may go on. */
  readonly following: () => boolean;
  /**
   * A Claude call there is announced and its result has not arrived, or it
   * ended and this Mac's copy holds the call but not yet its result.
   */
  readonly callOpen: () => boolean;
};

export class RecordCopy {
  /** The record's copy, one at a time. */
  private copying: Promise<void> = Promise.resolve();
  /** A trailing live copy, coalesced while a copy is scheduled or in flight. */
  private timer: (() => void) | undefined;
  private live: Promise<void> | undefined;
  private pending = false;
  private copiedAt = Number.NEGATIVE_INFINITY;
  /** How far each file of the copy was read for its calls, by its path. */
  private readonly callsReadTo = new Map<string, number>();
  /** The Claude calls the copy holds, and those whose results it holds. */
  private readonly calls = new Set<string>();
  private readonly results = new Set<string>();
  /**
   * Offsets of staged skill files sent by an older work computer, kept for
   * this `RecordCopy`'s life (keyed by record dir) so live copies never
   * resend them while still writing zero staged bytes to disk.
   */
  private skippedStaged: { dir: string; offsets: Map<string, number> } | undefined;
  /**
   * The last copy failed: live copies wait until a copy that is not live - a
   * turn's end, a reconnect or the session's release - brings the record
   * home, so a copy that computer refused is not asked again every second
   * while a call's result is missing here (INF-4240).
   */
  private failed = false;

  /** `dir` is where this Mac keeps the copy: its open session's record folder. */
  constructor(
    private readonly options: RecordCopyOptions,
    public dir: string,
  ) {}

  /** Claude may announce a call before its refreshable transcript has reached disk. */
  growing(): boolean {
    return (
      this.options.callOpen() &&
      speaksRecordRefresh(this.options.devices.version(this.options.deviceId)?.contract ?? "")
    );
  }

  /**
   * This Mac's copy holds one of these Claude calls but not yet its result.
   * The client reports a call's end as it streams the result, and can write
   * that result to its transcript afterwards, even after its next request
   * has started, so a finished call can lack its result here until a later
   * copy. The copy is read once for the whole set, however many calls a
   * turn has ended (INF-3705).
   */
  awaitsAnyResult(callIds: ReadonlySet<string>): boolean {
    if (callIds.size === 0) return false;
    this.readCalls();
    for (const id of callIds) if (this.calls.has(id) && !this.results.has(id)) return true;
    return false;
  }

  /**
   * Reads the calls and results the copy took in since the last read, from
   * the record's own transcripts at the top of its folder, never the skills
   * a session staged beside them.
   */
  private readCalls(): void {
    for (const { path, offset } of transcripts(this.dir)) {
      const read = this.callsReadTo.get(path) ?? 0;
      // A file copied whole again shorter is read again from its start.
      const from = offset < read ? 0 : read;
      if (offset === from) continue;
      const found = claudeCallsBetween(path, from, offset);
      for (const id of found.calls) this.calls.add(id);
      for (const id of found.results) this.results.add(id);
      this.callsReadTo.set(path, from + found.bytes);
    }
  }

  /** Coalesced copies outside the event lane, repeated while a call's transcript can still grow. */
  duringTurn(): void {
    if (
      this.failed ||
      !this.options.following() ||
      !this.options.devices.inReach(this.options.deviceId)
    )
      return;
    this.pending = true;
    if (this.timer !== undefined || this.live) return;
    const delay = Math.min(
      LIVE_COPY_MS,
      Math.max(0, this.copiedAt + LIVE_COPY_MS - this.options.now()),
    );
    this.timer = (this.options.schedule ?? scheduleCopy)(delay, () => {
      this.timer = undefined;
      this.live = this.copy()
        .catch(() => undefined) // copy() records the failure; turn end, reconnect and release retry.
        .finally(() => {
          this.live = undefined;
          if (this.pending || this.growing()) this.duringTurn();
        });
    });
  }

  cancelLive(): void {
    this.timer?.();
    this.timer = undefined;
    this.pending = false;
  }

  /**
   * Brings this Mac's copy of the conversation's record up to the
   * computer's, from where each file's copy ends; a file the computer
   * rewrote shorter is rewritten from where it differs.
   */
  copy(): Promise<void> {
    this.cancelLive();
    const { task, deviceId, devices } = this.options;
    const recordDir = this.dir;
    const run = this.copying.then(async () => {
      this.copiedAt = this.options.now();
      let refresh = speaksRecordRefresh(devices.version(deviceId)?.contract ?? "");
      const skippedStaged = this.skippedFor(recordDir);
      try {
        let more = true;
        while (more) {
          const from = boundedFrom(this.held(recordDir), [], skippedStaged);
          const answer = (await devices.ask(deviceId, "inf:session:copy", [
            {
              task,
              from,
              ...(refresh ? { refresh: true } : {}),
            },
          ])) as WorkOrderResponse<"inf:session:copy">;
          let nonStaged = false;
          for (const file of answer.files) {
            if (isStagedRecordPath(file.name)) {
              skippedStaged.set(file.name, file.offset + Buffer.byteLength(file.data, "base64"));
              continue;
            }
            nonStaged = true;
            writeAt(recordDir, file);
          }
          refresh = false;
          more =
            answer.more &&
            answer.files.length > 0 &&
            (nonStaged || from.length < SESSION_COPY_FROM_MAX);
        }
      } catch (caught) {
        this.failed = true;
        throw caught;
      }
      this.failed = false;
    });
    this.copying = run.catch((caught: unknown) =>
      this.options.log(`could not copy ${task}'s record home: ${errorText(caught)}`),
    );
    return run;
  }

  /**
   * Replaces the words from outside due under `rule` in this copy: each file
   * that computer replaced (`changed`), and any file of this copy that still
   * holds some, from a pass a drop cut short, is copied whole; one that
   * computer no longer holds is replaced here. Answers whether any file was
   * due here, and whether a drop cut the copy short.
   */
  async replaceDue(
    changed: readonly string[],
    rule: Parameters<typeof dueIn>[1],
    legacy: Parameters<typeof dueIn>[2],
  ): Promise<{ any: boolean; short: boolean }> {
    const names = new Set(changed);
    const recordDir = this.dir;
    for (const file of textFilesUnder(recordDir))
      if (await dueIn(file, rule, legacy, undefined))
        names.add(relative(recordDir, file).split(sep).join("/"));
    if (names.size === 0) return { any: false, short: false };
    const copied = await this.copyWhole([...names]);
    for (const name of copied.absent)
      rewriteOutsideData(join(recordDir, ...name.split("/")), rule, legacy);
    return { any: true, short: copied.short.length > 0 };
  }

  /**
   * These files of the record, copied whole after that computer wrote them
   * again shorter: each is written beside this Mac's copy and put in its
   * place once whole, so the copy never mixes old and new words, while the
   * rest of the record is copied on as usual. Answers the files that
   * computer does not hold, and those a drop cut short.
   */
  copyWhole(names: readonly string[]): Promise<{ absent: string[]; short: string[] }> {
    const { task, deviceId, devices } = this.options;
    const recordDir = this.dir;
    const staging = `${recordDir}.whole`;
    const wanted = new Map(names.map((name) => [name, 0]));
    const whole = new Set<string>();
    const seen = new Set<string>();
    const run = this.copying.then(async () => {
      rmSync(staging, { recursive: true, force: true });
      const skippedStaged = this.skippedFor(recordDir);
      try {
        let more = true;
        while (more) {
          const from = boundedFrom(
            this.held(recordDir).filter((file) => !wanted.has(file.name)),
            [...wanted]
              .filter(([name]) => !whole.has(name))
              .map(([name, offset]) => ({ name, offset })),
            skippedStaged,
          );
          const answer = (await devices.ask(deviceId, "inf:session:copy", [
            { task, from },
          ])) as WorkOrderResponse<"inf:session:copy">;
          let nonStaged = false;
          for (const file of answer.files) {
            if (isStagedRecordPath(file.name)) {
              skippedStaged.set(file.name, file.offset + Buffer.byteLength(file.data, "base64"));
              continue;
            }
            nonStaged = true;
            if (!wanted.has(file.name)) {
              writeAt(recordDir, file);
              continue;
            }
            if (whole.has(file.name)) continue;
            seen.add(file.name);
            writeAt(staging, file);
            const end = file.offset + Buffer.byteLength(file.data, "base64");
            wanted.set(file.name, end);
            if (end < file.size) continue;
            const target = join(recordDir, ...file.name.split("/"));
            mkdirSync(dirname(target), { recursive: true });
            renameSync(join(staging, ...file.name.split("/")), target);
            whole.add(file.name);
          }
          more =
            answer.more &&
            answer.files.length > 0 &&
            (nonStaged || from.length < SESSION_COPY_FROM_MAX);
        }
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
      return {
        absent: names.filter((name) => !seen.has(name)),
        short: names.filter((name) => seen.has(name) && !whole.has(name)),
      };
    });
    this.copying = run.then(
      () => undefined,
      (caught: unknown) =>
        this.options.log(`could not copy ${task}'s record home whole: ${errorText(caught)}`),
    );
    return run;
  }

  /** Every non-staged file of this Mac's copy, by its path under the record's folder. */
  private held(dir: string): HeldFile[] {
    return copiedFiles(dir);
  }

  private skippedFor(dir: string): Map<string, number> {
    if (this.skippedStaged?.dir !== dir) {
      this.skippedStaged = { dir, offsets: new Map() };
    }
    return this.skippedStaged.offsets;
  }
}

/**
 * Builds the `from` list for one `inf:session:copy` order: always includes
 * every non-staged record file (so an oversized record is refused cleanly
 * rather than dropping names), and fills any remaining room up to
 * `SESSION_COPY_FROM_MAX` with staged offsets an older work computer sent.
 */
function boundedFrom(
  held: readonly HeldFile[],
  also: readonly { name: string; offset: number }[],
  skippedStaged: ReadonlyMap<string, number>,
): { name: string; offset: number }[] {
  const base = [...held, ...also];
  const room = Math.max(0, SESSION_COPY_FROM_MAX - base.length);
  if (room === 0 || skippedStaged.size === 0) return base;
  const extra: { name: string; offset: number }[] = [];
  for (const [name, offset] of skippedStaged) {
    extra.push({ name, offset });
    if (extra.length >= room) break;
  }
  return [...base, ...extra];
}

function transcripts(dir: string): { path: string; offset: number }[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) return [];
    const path = join(dir, entry.name);
    try {
      return [{ path, offset: statSync(path).size }];
    } catch {
      return [];
    }
  });
}

/**
 * Every regular non-staged file under `dir`, by its path there, with where it
 * ends. Staged skill folders and symbolic links are skipped.
 */
function copiedFiles(dir: string): { name: string; offset: number }[] {
  const files: { name: string; offset: number }[] = [];
  const walk = (folder: string, prefix: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (prefix === "" && isStagedRecordPath(name)) continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        walk(path, name);
        continue;
      }
      for (const offset of fileEnd(path)) files.push({ name, offset });
    }
  };
  walk(dir, "");
  return files;
}

function fileEnd(path: string): number[] {
  try {
    const stat = statSync(path);
    return stat.isFile() ? [stat.size] : [];
  } catch {
    return [];
  }
}

function writeAt(
  dir: string,
  file: { name: string; size: number; offset: number; data: string },
): boolean {
  const path = join(dir, ...file.name.split("/"));
  if (relative(dir, path).startsWith("..")) return false;
  mkdirSync(dirname(path), { recursive: true });
  const bytes = Buffer.from(file.data, "base64");
  const fd = openSync(path, "a+");
  closeSync(fd);
  const handle = openSync(path, "r+");
  try {
    let written = 0;
    while (written < bytes.length)
      written += writeSync(handle, bytes, written, bytes.length - written, file.offset + written);
    const end = file.offset + bytes.length;
    if (end >= file.size) ftruncateSync(handle, end);
  } finally {
    closeSync(handle);
  }
  return true;
}
