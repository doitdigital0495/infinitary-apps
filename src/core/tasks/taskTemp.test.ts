import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { tableRowsReadSettled } from "../../../tests/helpers/tableRowsRead";
import { appPathsFor } from "../paths";
import { ANTIGRAVITY_FOLDER, claimAntigravityHome, STAGED_FOLDER } from "../session/stagingFolders";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";
import {
  OLDER_TEMP_MARKER_NAME,
  provisionTaskTemp,
  removeOwnedTempFolder,
  TaskTempFiles,
  TEMP_DIR_NAME,
  TEMP_MARKER_NAME,
} from "./taskTemp";

/**
 * The Infinitary rename (step 8 of FI3-1780's plan): a task's temporary
 * folder is marked with Infinitary's marker now, and one Firstmate 3000
 * provisioned before the update is still the app's to remove at the close.
 */
describe("a task's temporary folder across the rename", () => {
  it("removes a folder Firstmate 3000 provisioned under its own marker, and marks new ones Infinitary's", async () => {
    const root = scratchDir("infinitary-task-temp-");
    const older = join(root, "older");
    mkdirSync(join(older, TEMP_DIR_NAME), { recursive: true });
    writeFileSync(join(older, OLDER_TEMP_MARKER_NAME), "fm3000-temp-v1\n");
    writeFileSync(join(older, TEMP_DIR_NAME, "download.zip"), "bytes");
    provisionTaskTemp(older);
    expect(existsSync(join(older, TEMP_MARKER_NAME))).toBe(false);
    const trash = join(root, "trash");
    const removed: string[] = [];
    const result = await removeOwnedTempFolder(older, trash, "older", (dir) => removed.push(dir));
    expect(result).toEqual({ status: "removed", bytes: 5 });
    expect(readdirSync(older)).toEqual([]);
    expect(removed).toHaveLength(1);

    // A marker that is not the app's, under the older name, is never ownership.
    const foreign = join(root, "foreign");
    mkdirSync(join(foreign, TEMP_DIR_NAME), { recursive: true });
    writeFileSync(join(foreign, OLDER_TEMP_MARKER_NAME), "someone else's\n");
    provisionTaskTemp(foreign);
    expect(existsSync(join(foreign, TEMP_MARKER_NAME))).toBe(false);
    expect(await removeOwnedTempFolder(foreign, trash, "foreign", () => {})).toEqual({
      status: "absent",
      bytes: 0,
    });

    const fresh = join(root, "fresh");
    provisionTaskTemp(fresh);
    expect(readdirSync(fresh).sort()).toEqual([TEMP_MARKER_NAME, TEMP_DIR_NAME].sort());
  });
});

/**
 * A pass reads only the closes since the last one (INF-3032), so a removal
 * its computer could not make yet comes back at the next pass with no close.
 */
describe("closed tasks' temporary folders", () => {
  it("tries a computer's removal again at the next pass, with no new close", async () => {
    const paths = appPathsFor(scratchDir("infinitary-task-temp-retry-"));
    const tasks = new TaskService({ db: openInMemoryDatabase(), now: () => 1_000, strict: true });
    seedTask(tasks, { id: "away", title: "away", status: "cancelled", deviceId: "mini" });
    const asked: (string | null | undefined)[] = [];
    let inReach = false;
    const temp = new TaskTempFiles({
      paths,
      tasks,
      deleteInBackground: () => {},
      now: () => 2_000,
      removePlaced: async (record) => {
        asked.push(record.deviceId);
        return inReach
          ? { status: "removed", bytes: 5 }
          : { status: "pending", bytes: 0, reason: "its computer is out of reach" };
      },
    });
    await temp.sweep();
    inReach = true;
    await temp.sweep();
    expect(asked).toEqual(["mini", "mini"]);
    expect(tasks.timeline("away").map((event) => event.text)).toEqual(
      expect.arrayContaining([
        "temporary files kept: its computer is out of reach",
        "temporary files removed, 5 B",
      ]),
    );
  });

  /**
   * Every pass tries each folder it kept again and says why it keeps it
   * once. Finding that earlier note by reading each kept task's whole
   * timeline held the main thread for over a second after a start, on a
   * record with thousands of tasks kept on computers out of reach (INF-5047).
   */
  it("finds a kept folder's earlier note without decoding the task's history", async () => {
    const paths = appPathsFor(scratchDir("infinitary-task-temp-history-"));
    const tasks = new TaskService({ db: openInMemoryDatabase(), now: () => 1_000, strict: true });
    seedTask(tasks, { id: "away", title: "away", status: "cancelled", deviceId: "mini" });
    for (let step = 1; step <= 40; step += 1)
      tasks.note("away", `step ${step} of the work is done`, { news: false });
    const temp = new TaskTempFiles({
      paths,
      tasks,
      deleteInBackground: () => {},
      now: () => 2_000,
      removePlaced: async () => ({
        status: "pending",
        bytes: 0,
        reason: "its computer is out of reach",
      }),
    });
    await temp.sweep();
    const { rows } = await tableRowsReadSettled("task_events", () => temp.sweep());
    // The one row read is the note it found, so it writes no second one.
    expect(rows).toHaveLength(1);
    expect(
      tasks
        .timeline("away")
        .filter((event) => event.text === "temporary files kept: its computer is out of reach"),
    ).toHaveLength(1);
  });
});

/**
 * Finished tasks still had their temporary folders after the close
 * (INA-415), two of them the folder they began with before they moved to
 * another computer.
 * Container storage is `taskTemp.containers.test.ts`.
 */
describe("a closed task's temporary folder that a plain delete leaves behind", () => {
  it("deletes a folder the task made read-only, such as a package cache", async () => {
    const root = scratchDir("infinitary-task-temp-read-only-");
    const folder = join(root, "task");
    provisionTaskTemp(folder);
    const cache = join(folder, TEMP_DIR_NAME, "cache", "package");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "index.js"), "code");
    chmodSync(cache, 0o555);
    const trash = join(root, "trash");
    // Left read-only, here or in the trash, it stops the sweep of old scratch folders at the next run's start.
    onTestFinished(() => {
      const trashed = existsSync(trash) ? readdirSync(trash) : [];
      for (const dir of [cache, ...trashed.map((name) => join(trash, name, "cache", "package"))])
        if (existsSync(dir)) chmodSync(dir, 0o700);
    });
    const deletes: Promise<void>[] = [];
    const removed = await removeOwnedTempFolder(folder, trash, "task", (dir) =>
      deletes.push(rm(dir, { recursive: true, force: true })),
    );
    expect(removed).toEqual({ status: "removed", bytes: 4 });
    await Promise.all(deletes);
    expect(readdirSync(trash)).toEqual([]);
  });

  it("removes the folder a moved task left here once its last computer has answered", async () => {
    const paths = appPathsFor(scratchDir("infinitary-task-temp-moved-"));
    const tasks = new TaskService({ db: openInMemoryDatabase(), now: () => 1_000, strict: true });
    seedTask(tasks, { id: "moved", title: "moved", status: "cancelled", deviceId: "mini" });
    const left = join(paths.crewmatesDir, "moved");
    provisionTaskTemp(left);
    writeFileSync(join(left, TEMP_DIR_NAME, "clone.tar"), "seven b");
    let inReach = false;
    const temp = new TaskTempFiles({
      paths,
      tasks,
      deleteInBackground: () => {},
      now: () => 2_000,
      removePlaced: async () =>
        inReach
          ? { status: "removed", bytes: 5 }
          : { status: "pending", bytes: 0, reason: "its computer is out of reach" },
    });
    await temp.sweep();
    expect(existsSync(join(left, TEMP_DIR_NAME))).toBe(true);
    inReach = true;
    await temp.sweep();
    expect(existsSync(join(left, TEMP_DIR_NAME))).toBe(false);
    await temp.sweep();
    expect(
      tasks
        .timeline("moved")
        .map((event) => event.text)
        .filter((text) => text.startsWith("temporary files")),
    ).toEqual([
      "temporary files kept: its computer is out of reach",
      "temporary files removed, 5 B",
      "temporary files left from before its move removed, 7 B",
    ]);
  });
});

/**
 * Goal (SCR-1779 parts 1 and 3): on task close, remove `sessions/staged/` and
 * `sessions/antigravity/` without touching `.jsonl` transcripts, symlink
 * targets, open tasks, reopened tasks, or live-held folders.
 */
describe("closed tasks' ephemeral session folders", () => {
  it("removes sessions/staged and sessions/antigravity on close while keeping .jsonl, symlink targets, and open or reopened tasks intact", async () => {
    const root = scratchDir("infinitary-task-temp-sessions-");
    const paths = appPathsFor(root);
    let now = 1_000;
    const tasks = new TaskService({ db: openInMemoryDatabase(), now: () => now, strict: true });

    const externalToken = join(root, "external-antigravity-oauth-token");
    writeFileSync(externalToken, "real-token");

    const plantSessions = (taskId: string) => {
      const sessionsDir = join(paths.crewmatesDir, taskId, "sessions");
      mkdirSync(join(sessionsDir, STAGED_FOLDER, "u1", "runbook-skills"), { recursive: true });
      writeFileSync(join(sessionsDir, STAGED_FOLDER, "u1", "runbook-skills", "s.md"), "skill");
      const agyCli = join(sessionsDir, ANTIGRAVITY_FOLDER, "antigravity-cli");
      mkdirSync(agyCli, { recursive: true });
      writeFileSync(join(agyCli, "conv.pb"), "cache");
      symlinkSync(externalToken, join(agyCli, "antigravity-oauth-token"));
      writeFileSync(join(sessionsDir, "transcript.jsonl"), '{"type":"message"}\n');
      return sessionsDir;
    };

    seedTask(tasks, { id: "closed-task", title: "closed", status: "cancelled" });
    const closedSessions = plantSessions("closed-task");

    tasks.create({ id: "open-task", title: "open", prompt: "Work", repoId: null });
    const openSessions = plantSessions("open-task");

    seedTask(tasks, { id: "reopened-task", title: "reopened", status: "cancelled" });
    const reopenedSessions = plantSessions("reopened-task");

    const deletes: Promise<void>[] = [];
    const temp = new TaskTempFiles({
      paths,
      tasks,
      deleteInBackground: (dir) => deletes.push(rm(dir, { recursive: true, force: true })),
      now: () => now,
      leftoversSettled: async (taskId) => {
        // Simulate a task being reopened before close-time cleanup deletes its session folders.
        if (taskId === "reopened-task") {
          tasks.starts.dispatch("reopened-task", {
            workspace: { repoDir: "", worktreeDir: "", branch: "" },
            accountId: null,
            assignee: "crewmate",
          });
        }
      },
    });

    await temp.sweep();
    await Promise.all(deletes);

    // Closed task: staged/ and antigravity/ removed; .jsonl and symlink target kept.
    expect(existsSync(join(closedSessions, STAGED_FOLDER))).toBe(false);
    expect(existsSync(join(closedSessions, ANTIGRAVITY_FOLDER))).toBe(false);
    expect(readFileSync(join(closedSessions, "transcript.jsonl"), "utf8")).toBe(
      '{"type":"message"}\n',
    );
    expect(readFileSync(externalToken, "utf8")).toBe("real-token");

    // Open task: completely untouched.
    expect(existsSync(join(openSessions, STAGED_FOLDER))).toBe(true);
    expect(existsSync(join(openSessions, ANTIGRAVITY_FOLDER))).toBe(true);

    // Reopened task: untouched while open, then cleaned when closed again.
    expect(existsSync(join(reopenedSessions, STAGED_FOLDER))).toBe(true);
    expect(existsSync(join(reopenedSessions, ANTIGRAVITY_FOLDER))).toBe(true);

    now += 5_000;
    tasks.close("reopened-task", { status: "done", reason: "answered", actor: "captain" });
    const releaseAgy = claimAntigravityHome(join(reopenedSessions, ANTIGRAVITY_FOLDER));
    const again = new TaskTempFiles({
      paths,
      tasks,
      deleteInBackground: (dir) => deletes.push(rm(dir, { recursive: true, force: true })),
      now: () => now,
    });
    try {
      await again.sweep();
      await Promise.all(deletes);
      // Staged goes, but live-held Antigravity folder stays while held (and is NOT marked cleared).
      expect(existsSync(join(reopenedSessions, STAGED_FOLDER))).toBe(false);
      expect(existsSync(join(reopenedSessions, ANTIGRAVITY_FOLDER))).toBe(true);
    } finally {
      releaseAgy();
    }
    // Sweeping again with the SAME TaskTempFiles instance retries and removes the released folder.
    await again.sweep();
    await Promise.all(deletes);
    expect(existsSync(join(reopenedSessions, ANTIGRAVITY_FOLDER))).toBe(false);
    expect(readFileSync(join(reopenedSessions, "transcript.jsonl"), "utf8")).toBe(
      '{"type":"message"}\n',
    );
    expect(readFileSync(externalToken, "utf8")).toBe("real-token");
  });
});
