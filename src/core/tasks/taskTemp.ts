import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  type Stats,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileSizeWords } from "@shared/attachments";
import { englishOf, said, saidLine, saidPart } from "@shared/i18n/said";
import type { KeptFilesKeep } from "@shared/keptFiles";
import type { AppPaths } from "../paths";
import { access, chmod, constants, lstat, mkdir, readdir, readFile, rename, rm } from "../plainFs";
import { removeClosedSessionFolders } from "../session/stagingFolders";
import type { TaskRetentionFields } from "../storage/taskRecords";
import { holdsMount, takeBackFolders } from "./containerFiles";
import { type KeptWorkingFiles, keptTempNote } from "./keptWorkingFiles";
import { TaskService } from "./taskService";

/**
 * A task's temporary folder (FI3-1701, option A): `crewmates/<taskId>/temp/`,
 * beside evidence, for bulk working material. The app provisions it and
 * records that with a marker beside the folder, never inside it, so emptying
 * the folder does not drop the contract. A folder named temp that the app
 * did not provision — including one a crewmate already filled — keeps the
 * week-long leftover policy. Cleanup removes only a provisioned folder, and
 * only after the task is done or dropped. Its walks read through `plainFs`,
 * so an app's `.asar` file inside is a file, never a mounted volume.
 */

export const TEMP_DIR_NAME = "temp";
/** Beside `temp/`, not inside it. A regular file; a link is not ownership. */
export const TEMP_MARKER_NAME = ".infinitary-temp";
export const TEMP_OWNERSHIP_TOKEN = "infinitary-temp-v1\n";
/**
 * The marker Firstmate 3000 wrote before the Infinitary rename, with its own
 * token: still ownership, so a folder it provisioned is removed at the close.
 */
export const OLDER_TEMP_MARKER_NAME = ".fm3000-temp";
const OLDER_TEMP_OWNERSHIP_TOKEN = "fm3000-temp-v1\n";

/** Each marker name with the token that makes it ownership, Infinitary's first. */
const MARKERS = [
  [TEMP_MARKER_NAME, TEMP_OWNERSHIP_TOKEN],
  [OLDER_TEMP_MARKER_NAME, OLDER_TEMP_OWNERSHIP_TOKEN],
] as const;

export type TempRemoval =
  | { status: "removed"; bytes: number }
  | { status: "kept"; bytes: number }
  | { status: "absent"; bytes: 0 }
  | { status: "pending"; bytes: 0; reason: string };

const ABSENT: TempRemoval = { status: "absent", bytes: 0 };

function pending(reason: string): TempRemoval {
  return { status: "pending", bytes: 0, reason };
}

function markerIsValidSync(path: string, token: string): boolean {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) return false;
    return readFileSync(path, "utf8") === token;
  } catch {
    return false;
  }
}

async function markerIsValid(path: string, token: string): Promise<boolean> {
  const stat = await lstat(path).catch(() => undefined);
  if (!stat?.isFile()) return false;
  const text = await readFile(path, "utf8").catch(() => undefined);
  return text === token;
}

/** The task folder's ownership marker under either name, or null when it has none of ours. */
async function ownedMarker(taskFolder: string): Promise<string | null> {
  for (const [name, token] of MARKERS) {
    const path = join(taskFolder, name);
    if (await markerIsValid(path, token)) return path;
  }
  return null;
}

/**
 * Creates the temporary folder and its ownership marker when the task does
 * not already have a temp directory with contents. An existing folder with
 * files and no marker is legacy and is left alone.
 */
export function provisionTaskTemp(taskFolder: string): void {
  mkdirSync(taskFolder, { recursive: true, mode: 0o700 });
  const temp = join(taskFolder, TEMP_DIR_NAME);
  const marker = join(taskFolder, TEMP_MARKER_NAME);
  if (MARKERS.some(([name, token]) => markerIsValidSync(join(taskFolder, name), token))) {
    const stat = lstatSync(temp, { throwIfNoEntry: false });
    if (!stat) mkdirSync(temp, { mode: 0o700 });
    return;
  }
  // A marker that is not ours, under either name, is not followed and not replaced.
  if (MARKERS.some(([name]) => lstatSync(join(taskFolder, name), { throwIfNoEntry: false })))
    return;
  const tempStat = lstatSync(temp, { throwIfNoEntry: false });
  if (tempStat?.isSymbolicLink() || (tempStat && !tempStat.isDirectory())) return;
  if (tempStat) {
    let entries: string[];
    try {
      entries = readdirSync(temp);
    } catch {
      return;
    }
    // Files and no marker: a legacy folder, left on the week-long policy.
    if (entries.length > 0) return;
  } else {
    mkdirSync(temp, { mode: 0o700 });
  }
  writeFileSync(marker, TEMP_OWNERSHIP_TOKEN, { mode: 0o600, flag: "wx" });
}

/** Whether a task's folder still holds its temporary folder, whoever made it. */
export async function holdsTemp(taskFolder: string): Promise<boolean> {
  return (await lstat(join(taskFolder, TEMP_DIR_NAME)).catch(() => undefined)) !== undefined;
}

/** Bytes under a path. A link is counted as a link and never followed. */
async function sizeOf(path: string): Promise<number> {
  const stat = await lstat(path).catch(() => undefined);
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  const entries = await readdir(path).catch(() => [] as string[]);
  for (const entry of entries) total += await sizeOf(join(path, entry));
  return total;
}

/**
 * What keeps a folder from being removed whole: a mounted volume, a folder
 * that could not be read, or one another account owns, as container storage
 * holds. `null` when nothing does.
 */
type Obstacle = "mounted" | "unread" | "foreign" | null;

const UNVERIFIED = "the temporary folder could not be verified";
/** In English, as a computer that runs work sends its reasons to the home, which words this one again. */
const OTHER_ACCOUNTS = englishOf(said("taskTempOtherAccounts"));

const OBSTACLE_REASONS = {
  mounted: "a volume is still mounted",
  unread: UNVERIFIED,
  foreign: OTHER_ACCOUNTS,
} as const;

/**
 * The first obstacle in a folder that `holdsMount` cleared: this walk opens
 * folders and knows a mount only by its device, which a folder mounted from
 * the same disk shares. Links are not followed. A folder of this account's
 * own that it closed to itself, such as a read-only package cache, is opened
 * on the way: a recursive delete stops at one.
 */
async function obstacleIn(path: string, stat: Stats, rootDev: number): Promise<Obstacle> {
  if (stat.dev !== rootDev) return "mounted";
  const own = process.geteuid === undefined || stat.uid === process.geteuid();
  if (own && process.geteuid && (stat.mode & 0o700) !== 0o700)
    await chmod(path, (stat.mode & 0o7777) | 0o700).catch(() => undefined);
  let entries: string[];
  try {
    entries = await readdir(path);
  } catch {
    return own ? "unread" : "foreign";
  }
  if (entries.length > 0 && !own && !(await canEmpty(path, stat))) return "foreign";
  for (const entry of entries) {
    const child = join(path, entry);
    const childStat = await lstat(child).catch(() => undefined);
    if (!childStat) return own ? "unread" : "foreign";
    if (childStat.dev !== rootDev && !childStat.isSymbolicLink()) return "mounted";
    if (!childStat.isDirectory()) continue;
    const below = await obstacleIn(child, childStat, rootDev);
    if (below) return below;
  }
  return null;
}

/** Another account's folder whose entries this account may remove all the same. */
async function canEmpty(path: string, stat: Stats): Promise<boolean> {
  // In a sticky folder only the owners remove an entry.
  if ((stat.mode & 0o1000) !== 0 && process.geteuid?.() !== 0) return false;
  return access(path, constants.R_OK | constants.W_OK | constants.X_OK).then(
    () => true,
    () => false,
  );
}

/** The obstacle left once container folders are taken back. */
async function obstacleLeft(path: string, stat: Stats): Promise<Obstacle> {
  if (await holdsMount(path)) return "mounted";
  const found = await obstacleIn(path, stat, stat.dev);
  if (found !== "foreign") return found;
  await takeBackFolders(path);
  return obstacleIn(path, stat, stat.dev);
}

/**
 * The week-long leftover pass must not fall through to a recursive delete
 * of a provisioned temporary folder that still holds a volume or another
 * account's folders. A missing folder, or a link, is not unsafe.
 */
export async function ownedTempUnsafe(taskFolder: string): Promise<boolean> {
  if (!(await ownedMarker(taskFolder))) return false;
  const temp = join(taskFolder, TEMP_DIR_NAME);
  const stat = await lstat(temp).catch(() => undefined);
  if (!stat?.isDirectory()) return false;
  const root = await lstat(taskFolder).catch(() => undefined);
  if (stat.dev !== root?.dev || (await holdsMount(temp))) return true;
  return (await obstacleIn(temp, stat, stat.dev)) !== null;
}

/**
 * Removes a provisioned temporary folder only: rename into the trash, then
 * delete in the background. A link, a mount, a root that cannot be verified
 * or another account's folder that could not be taken back stays in place:
 * in the trash, a delete that stops at one would fail with nobody told.
 * Never force-detaches a volume and never follows a link. A folder the app
 * did not provision is left for the week-long pass.
 */
export async function removeOwnedTempFolder(
  taskFolder: string,
  trashDir: string,
  taskId: string,
  deleteInBackground: (dir: string) => void,
  /**
   * Moves the verified folder apart instead of into the trash, while the
   * person keeps working files longer (`KeptWorkingFiles.keepTemp`);
   * answers whether it moved.
   */
  keepApart?: (temp: string) => Promise<boolean>,
): Promise<TempRemoval> {
  const root = await lstat(taskFolder).catch(() => undefined);
  // A missing folder, or one that is itself a link, is left alone. The app
  // provisions a real directory, so a link is not this contract.
  if (!root?.isDirectory() || root.isSymbolicLink()) return ABSENT;
  const marker = await ownedMarker(taskFolder);
  if (!marker) return ABSENT;
  const temp = join(taskFolder, TEMP_DIR_NAME);
  const stat = await lstat(temp).catch(() => undefined);
  if (!stat) {
    await rm(marker, { force: true }).catch(() => undefined);
    return ABSENT;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return pending(UNVERIFIED);
  }
  const obstacle = stat.dev === root.dev ? await obstacleLeft(temp, stat) : "mounted";
  if (obstacle) return pending(OBSTACLE_REASONS[obstacle]);
  const bytes = await sizeOf(temp);
  const aside = join(trashDir, `${taskId}-temp-${randomUUID().slice(0, 8)}`);
  const moved = keepApart
    ? await keepApart(temp)
    : await mkdir(trashDir, { recursive: true })
        .catch(() => undefined)
        .then(() => rename(temp, aside))
        .then(
          () => true,
          () => false,
        );
  if (!moved) return pending("safe removal is uncertain");
  await rm(marker, { force: true }).catch(() => undefined);
  if (keepApart) return { status: "kept", bytes };
  deleteInBackground(aside);
  return { status: "removed", bytes };
}

type TasksReader = Pick<
  TaskService,
  "get" | "listClosedRetentionFields" | "retentionFields" | "note" | "onChange" | "hasNoteWith"
>;

export type TaskTempFilesOptions = {
  paths: Pick<AppPaths, "crewmatesDir" | "worktreeTrashDir">;
  tasks: TasksReader;
  deleteInBackground: (dir: string) => void;
  now: () => number;
  /**
   * Only an acknowledged answer clears a task on another computer. With a
   * `keep`, a computer that lists `kept-files-there` moves the folder into
   * its own Kept working files folder and answers `kept`.
   */
  removePlaced?: (record: TaskRetentionFields, keep?: KeptFilesKeep) => Promise<TempRemoval>;
  /** The computer lists `kept-files-there`, so it keeps the folder there on a `keep`. */
  keepsThere?: (deviceId: string) => boolean;
  /**
   * The close's sweep of what the task left running, which ends programs
   * holding the folder before it goes (docs/leftover-programs.md); resolved when none began.
   */
  leftoversSettled?: (taskId: string) => Promise<void>;
  /**
   * The person's Keep a closed task's working files (docs/task-retention.md,
   * "Keeping working files longer"): longer than a week, a task's folder
   * moves apart at the close instead of going, here or on the computer that
   * runs it. A computer without `kept-files-there` still gets its plain
   * cleanup order at the close: its folder may hold long tool answers and
   * files from outside, which go at the close whatever the setting, and
   * only clean-temp reaches them there.
   */
  keep?: Pick<KeptWorkingFiles, "keptUntil" | "keepTemp" | "keepThere" | "outsideGone">;
};

/** The folder where the task ended, or the one a task that moved left here. */
type Folder = "last" | "left";

/** What each folder's notes are kept under, so each is noted once per close. */
const NOTED = {
  last: { removed: "tempRemoved", kept: "tempKept" },
  left: { removed: "leftTempRemoved", kept: "leftTempKept" },
} as const;

/**
 * Removes each closed task's provisioned temporary folder at the close,
 * then retries a removal that could not finish. A task that moved to
 * another computer has one there and the one it began with here. Live work does
 * not hold the folder: a successor reads evidence, not this temporary folder.
 * Open and active tasks, including a failure that can resume, are never
 * touched, because their records are not closed.
 */
export class TaskTempFiles {
  private readonly cleared = new Set<string>();
  private running: Promise<void> | undefined;
  private again = false;
  private lastPassAt = Number.NEGATIVE_INFINITY;
  /** Closed tasks a pass could not clear yet, tried again at the next. */
  private retry = new Set<string>();

  constructor(private readonly options: TaskTempFilesOptions) {}

  watch(): () => void {
    return this.options.tasks.onChange(({ taskIds }) => {
      const closedSince = taskIds.some((id) => {
        const record = this.options.tasks.get(id);
        return (
          record !== undefined &&
          TaskService.isClosed(record) &&
          (record.closedAt ?? 0) >= this.lastPassAt
        );
      });
      if (closedSince) void this.sweep();
    });
  }

  sweep(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          await Promise.resolve();
          this.again = false;
          await this.pass().catch((caught) => {
            console.warn("[tasks] the pass over closed tasks' temporary folders failed:", caught);
          });
        } while (this.again);
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  async settled(): Promise<void> {
    await this.running;
  }

  /**
   * The first pass reads every closed task; a later one only the closes
   * since the last pass and the tasks it could not clear, never the whole
   * record (INF-3032).
   */
  private async pass(): Promise<void> {
    const now = this.options.now();
    const since = this.lastPassAt;
    const tasks = this.options.tasks;
    const closed = tasks.listClosedRetentionFields(
      since === Number.NEGATIVE_INFINITY ? null : since,
      null,
    );
    const left = tasks.retentionFields([...this.retry]);
    // Only once read: a pass that failed before reads its closes again.
    this.lastPassAt = now;
    this.retry = new Set();
    const read = new Set<string>();
    for (const record of [...closed, ...left]) {
      if (read.has(record.id)) continue;
      read.add(record.id);
      if (!TaskService.isClosed(record) || record.closedAt === null) continue;
      const key = `${record.id}@${record.closedAt}`;
      if (this.cleared.has(key)) continue;
      this.retry.add(record.id);
      try {
        await this.options.leftoversSettled?.(record.id);
        if (!(await this.clear(record, record.closedAt))) continue;
        this.cleared.add(key);
        this.retry.delete(record.id);
      } catch (caught) {
        this.notePending(record.id, pendingReason(caught));
      }
    }
  }

  /** False when a folder has to be tried again. */
  private async clear(record: TaskRetentionFields, closedAt: number): Promise<boolean> {
    const deviceId = record.deviceId;
    let there: TempRemoval | undefined;
    if (deviceId) {
      const keep = this.options.keepsThere?.(deviceId)
        ? (this.options.keep?.keepThere(record.id, closedAt) ?? undefined)
        : undefined;
      there = await this.removeThere(record, keep);
      if (!this.noteResult(record.id, closedAt, there, "last")) return false;
    }
    const here = await this.removeHere(record, closedAt);
    // Re-check right before removing ephemeral session folders that the task
    // is still closed under this close and was not reopened while waiting.
    let sessionPending: "held" | "failed" | null = null;
    const latest = this.options.tasks.get(record.id);
    if (latest && TaskService.isClosed(latest) && latest.closedAt === closedAt) {
      sessionPending = await removeClosedSessionFolders(
        this.folderHere(record.id),
        this.options.paths.worktreeTrashDir,
        record.id,
        this.options.deleteInBackground,
      );
    }
    if (!this.noteResult(record.id, closedAt, here, there ? "left" : "last")) return false;
    if (sessionPending !== null) return false;
    // `absent` also answers for a folder without the app's marker, which the
    // week-long pass still has to take, on either computer.
    if (there?.status !== "absent" && !(await holdsTemp(this.folderHere(record.id))))
      this.options.keep?.outsideGone(record.id);
    return true;
  }

  private async removeThere(
    record: TaskRetentionFields,
    keep: KeptFilesKeep | undefined,
  ): Promise<TempRemoval> {
    // The files its reports handed on stay: a steer after the close still
    // hands them, and they go with its other leftover files a week on, or
    // later while live work builds on it (`closedTaskFiles.ts`).
    if (!this.options.removePlaced) return pending("its computer is out of reach");
    return this.options.removePlaced(record, keep);
  }

  private folderHere(taskId: string): string {
    return join(this.options.paths.crewmatesDir, taskId);
  }

  private removeHere(record: TaskRetentionFields, closedAt: number): Promise<TempRemoval> {
    const keep = this.options.keep;
    const keeping = keep && keep.keptUntil(closedAt) !== null;
    return removeOwnedTempFolder(
      this.folderHere(record.id),
      this.options.paths.worktreeTrashDir,
      record.id,
      this.options.deleteInBackground,
      keeping ? (temp) => keep.keepTemp(record.id, closedAt, temp) : undefined,
    );
  }

  /** Notes how a removal ended; false when it is to be tried again. */
  private noteResult(
    taskId: string,
    closedAt: number,
    result: TempRemoval,
    folder: Folder,
  ): boolean {
    if (result.status === "pending") {
      this.notePending(taskId, result.reason);
      return false;
    }
    if (result.status === "removed" && result.bytes > 0)
      this.noteRemoved(taskId, closedAt, result.bytes, folder);
    if (result.status === "kept") this.noteKept(taskId, closedAt, result.bytes, folder);
    return true;
  }

  // Each note is written once: the pass tries every task it could not clear
  // again, so its check reads the task's notes alone, never its history.
  private noteRemoved(taskId: string, closedAt: number, bytes: number, folder: Folder): void {
    const key = NOTED[folder].removed;
    if (this.options.tasks.hasNoteWith(taskId, key, closedAt)) return;
    const size = fileSizeWords(bytes);
    const line =
      folder === "left"
        ? saidLine(said("taskTempMovedRemoved", { size }))
        : { text: `temporary files removed, ${size}` };
    this.options.tasks.note(taskId, line.text, {
      news: false,
      data: { ...("said" in line && { said: line.said }), [key]: closedAt, bytes },
    });
  }

  private noteKept(taskId: string, closedAt: number, bytes: number, folder: Folder): void {
    const key = NOTED[folder].kept;
    if (this.options.tasks.hasNoteWith(taskId, key, closedAt)) return;
    const until = this.options.keep?.keptUntil(closedAt) ?? Number.POSITIVE_INFINITY;
    const line = keptTempNote(until, bytes);
    this.options.tasks.note(taskId, line.text, {
      news: false,
      data: {
        said: line.said,
        [key]: closedAt,
        bytes,
        keptUntil: Number.isFinite(until) ? until : null,
      },
    });
  }

  private notePending(taskId: string, reason: string): void {
    if (this.options.tasks.hasNoteWith(taskId, "tempPending", reason)) return;
    const line =
      reason === OTHER_ACCOUNTS
        ? saidLine(said("taskTempKept", { reason: saidPart("taskTempOtherAccounts") }))
        : { text: `temporary files kept: ${reason}` };
    this.options.tasks.note(taskId, line.text, {
      news: false,
      data: { ...("said" in line && { said: line.said }), tempPending: reason },
    });
  }
}

function pendingReason(caught: unknown): string {
  const message = caught instanceof Error ? caught.message : "";
  if (message.includes("out of reach")) return "its computer is out of reach";
  if (message.includes("needs an update")) return "its computer needs an update";
  if (message.includes("not closed") || message.includes("writers"))
    return "its writers have not stopped";
  return "safe removal is uncertain";
}
