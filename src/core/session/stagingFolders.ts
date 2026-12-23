import { randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { lstat, mkdir, readdir, rename, rm, rmdir } from "../plainFs";

/**
 * The folder beside a session's record that holds every session's staged
 * skills: one folder per session under it, `staged/<id>`.
 */
export const STAGED_FOLDER = "staged";

/**
 * The crewmate's Antigravity store beside its session record, holding
 * binary conversation caches and hooks (`antigravityCrewHome`).
 */
export const ANTIGRAVITY_FOLDER = "antigravity";

/**
 * What earlier versions staged straight into the record folder, shared by
 * every session of the task; nothing reads them now.
 */
export const SHARED_STAGING: readonly string[] = [
  "project-skills",
  "personal-skills",
  "runbook-files",
  "runbook-skills",
];

/** Whether a slash-separated path under `sessions/` belongs to staged skills. */
export function isStagedRecordPath(name: string): boolean {
  const [top = ""] = name.split("/");
  return top === STAGED_FOLDER || SHARED_STAGING.includes(top);
}

/** The staging folders an open session of this process holds, by resolved path. */
const held = new Set<string>();

/** How many open Antigravity sessions of this process hold each `sessions/antigravity` folder. */
const heldAntigravity = new Map<string, number>();

export type StagingFolder = { dir: string; release: () => Promise<void> };

/** Marks a task's `sessions/antigravity` folder held while an Antigravity session runs in it. */
export function claimAntigravityHome(home: string): () => void {
  const key = resolve(home);
  heldAntigravity.set(key, (heldAntigravity.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (heldAntigravity.get(key) ?? 1) - 1;
    if (left > 0) heldAntigravity.set(key, left);
    else heldAntigravity.delete(key);
  };
}

/** Whether any live Antigravity session of this process currently holds `home`. */
export function hasHeldAntigravityHome(home: string): boolean {
  return (heldAntigravity.get(resolve(home)) ?? 0) > 0;
}

/** Whether any live session of this process holds a staging folder under `recordDir/staged`. */
export function hasHeldStagingIn(recordDir: string): boolean {
  const prefix = `${resolve(recordDir, STAGED_FOLDER)}${sep}`;
  for (const path of held) {
    if (path.startsWith(prefix)) return true;
  }
  return false;
}

/** Removes a real directory without following a symlink at `path` itself. */
async function removeRealDir(path: string): Promise<void> {
  const stat = await lstat(path).catch(() => undefined);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return;
  await rm(path, { recursive: true, force: true }).catch(() => {});
}

/**
 * A folder of its own, beside the session's record, for what a coding
 * session stages for its model - its skills, linked or written. Every
 * session of a task records into the same folder, and two of them can be
 * open at once: staged into one shared folder, each rebuilt it from nothing
 * under the other, and an attach failed on a folder the other had just made
 * (INF-2054).
 * The session holds its folder until it releases it at its end, which
 * removes that folder (and the empty `staged/` parent when no other session
 * holds one). Each claim also sweeps any leftover unheld folders from an
 * interrupted process and the shared folders earlier versions left. One
 * process at a time works from a data folder (the app's single-instance
 * lock, a work computer's running lock), so what it holds is every folder in
 * use.
 */
export async function claimStagingFolder(recordDir: string): Promise<StagingFolder> {
  const root = join(recordDir, STAGED_FOLDER);
  const dir = join(root, randomUUID());
  const key = resolve(dir);
  held.add(key);
  const rootStat = await lstat(root).catch(() => undefined);
  const unheldStaged: string[] = [];
  if (rootStat && !rootStat.isSymbolicLink() && rootStat.isDirectory()) {
    const names = await readdir(root).catch(() => [] as string[]);
    for (const name of names) {
      const candidate = join(root, name);
      if (!held.has(resolve(candidate))) unheldStaged.push(candidate);
    }
  }
  await Promise.all([
    ...unheldStaged.map((path) => removeRealDir(path)),
    ...SHARED_STAGING.map((name) => removeRealDir(join(recordDir, name))),
  ]);
  let released = false;
  return {
    dir,
    release: async () => {
      if (released) return;
      released = true;
      held.delete(key);
      await removeRealDir(dir);
      // Remove empty `staged/` only when it is a real directory with no remaining entries.
      const stat = await lstat(root).catch(() => undefined);
      if (stat && !stat.isSymbolicLink() && stat.isDirectory()) {
        await rmdir(root).catch(() => {});
      }
    },
  };
}

/**
 * Moves a real directory into `trashDir` and deletes it in the background,
 * falling back to an in-place removal when rename fails. Never follows a
 * symlink at `target` or inside it. Answers whether the target is gone (or
 * was absent / a symlink left alone); false when a real directory remains.
 */
async function trashRealDir(
  target: string,
  trashDir: string,
  label: string,
  deleteInBackground: (dir: string) => void,
): Promise<boolean> {
  const stat = await lstat(target).catch(() => undefined);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return true;
  const aside = join(trashDir, `${label}-${randomUUID().slice(0, 8)}`);
  const moved = await mkdir(trashDir, { recursive: true })
    .catch(() => undefined)
    .then(() => rename(target, aside))
    .then(
      () => true,
      () => false,
    );
  if (moved) {
    deleteInBackground(aside);
    return true;
  }
  await rm(target, { recursive: true, force: true }).catch(() => {});
  const after = await lstat(target).catch(() => undefined);
  return !after || after.isSymbolicLink() || !after.isDirectory();
}

export type SessionCleanupPending = "held" | "failed";

/**
 * Removes a closed task's ephemeral session folders (`staged/`, legacy shared
 * staging folders, and `antigravity/`) without touching any `.jsonl`
 * transcripts, without following symbolic links, and without removing any
 * folder currently held by a live session of this process.
 * Answers `"held"` when a live session held a folder, `"failed"` when a real
 * directory could not be removed yet, or `null` when nothing remains to retry.
 */
export async function removeClosedSessionFolders(
  taskFolder: string,
  trashDir: string,
  taskId: string,
  deleteInBackground: (dir: string) => void,
): Promise<SessionCleanupPending | null> {
  const rootStat = await lstat(taskFolder).catch(() => undefined);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null;
  const sessionsDir = join(taskFolder, "sessions");
  const sessionsStat = await lstat(sessionsDir).catch(() => undefined);
  if (!sessionsStat || sessionsStat.isSymbolicLink() || !sessionsStat.isDirectory()) return null;

  let heldLeft = false;
  let failedLeft = false;

  const stagedRoot = join(sessionsDir, STAGED_FOLDER);
  const stagedStat = await lstat(stagedRoot).catch(() => undefined);
  if (stagedStat && !stagedStat.isSymbolicLink() && stagedStat.isDirectory()) {
    if (!hasHeldStagingIn(sessionsDir)) {
      if (!(await trashRealDir(stagedRoot, trashDir, `${taskId}-staged`, deleteInBackground)))
        failedLeft = true;
    } else {
      const names = await readdir(stagedRoot).catch(() => [] as string[]);
      for (const name of names) {
        const entry = join(stagedRoot, name);
        if (held.has(resolve(entry))) {
          heldLeft = true;
          continue;
        }
        if (!(await trashRealDir(entry, trashDir, `${taskId}-staged`, deleteInBackground)))
          failedLeft = true;
      }
    }
  }

  for (const name of SHARED_STAGING) {
    if (
      !(await trashRealDir(
        join(sessionsDir, name),
        trashDir,
        `${taskId}-${name}`,
        deleteInBackground,
      ))
    )
      failedLeft = true;
  }

  const antigravityDir = join(sessionsDir, ANTIGRAVITY_FOLDER);
  const antigravityStat = await lstat(antigravityDir).catch(() => undefined);
  if (antigravityStat && !antigravityStat.isSymbolicLink() && antigravityStat.isDirectory()) {
    if (hasHeldAntigravityHome(antigravityDir)) {
      heldLeft = true;
    } else if (
      !(await trashRealDir(antigravityDir, trashDir, `${taskId}-antigravity`, deleteInBackground))
    ) {
      failedLeft = true;
    }
  }

  if (heldLeft) return "held";
  if (failedLeft) return "failed";
  return null;
}
