import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  ANTIGRAVITY_FOLDER,
  claimAntigravityHome,
  claimStagingFolder,
  removeClosedSessionFolders,
  SHARED_STAGING,
  STAGED_FOLDER,
} from "./stagingFolders";

/**
 * Goal (SCR-1779 parts 1 and 3): remove a session's staged skill copies on
 * release and a closed task's staged and Antigravity session folders on close,
 * while keeping every `.jsonl` transcript, live-held folder and symlink target.
 */
describe("stagingFolders release and close-time cleanup", () => {
  it("removes staged/<uuid> and empty staged/ on session release while keeping .jsonl transcripts and sibling live sessions", async () => {
    const recordDir = join(scratchDir("infinitary-staging-release-"), "sessions");
    mkdirSync(recordDir, { recursive: true });
    const transcript = join(recordDir, "session-1.jsonl");
    writeFileSync(transcript, '{"type":"session"}\n');

    const first = await claimStagingFolder(recordDir);
    const second = await claimStagingFolder(recordDir);
    mkdirSync(join(first.dir, "runbook-skills"), { recursive: true });
    writeFileSync(join(first.dir, "runbook-skills", "SKILL.md"), "first");
    mkdirSync(join(second.dir, "runbook-skills"), { recursive: true });
    writeFileSync(join(second.dir, "runbook-skills", "SKILL.md"), "second");

    await first.release();
    expect(existsSync(first.dir)).toBe(false);
    expect(existsSync(join(second.dir, "runbook-skills", "SKILL.md"))).toBe(true);
    expect(readFileSync(transcript, "utf8")).toBe('{"type":"session"}\n');

    await second.release();
    expect(existsSync(second.dir)).toBe(false);
    expect(existsSync(join(recordDir, STAGED_FOLDER))).toBe(false);
    expect(readFileSync(transcript, "utf8")).toBe('{"type":"session"}\n');
  });

  it("unlinks symbolic links inside staged/<uuid> on release without following them or touching their targets", async () => {
    const root = scratchDir("infinitary-staging-symlink-");
    const recordDir = join(root, "sessions");
    const externalDir = join(root, "external-skill");
    mkdirSync(recordDir, { recursive: true });
    mkdirSync(externalDir, { recursive: true });
    const externalFile = join(externalDir, "SKILL.md");
    writeFileSync(externalFile, "keep me");

    const staging = await claimStagingFolder(recordDir);
    mkdirSync(staging.dir, { recursive: true });
    symlinkSync(externalDir, join(staging.dir, "linked-skill"));
    symlinkSync(externalFile, join(staging.dir, "linked-file"));

    await staging.release();
    expect(existsSync(staging.dir)).toBe(false);
    expect(readFileSync(externalFile, "utf8")).toBe("keep me");
  });

  it("removes closed task staged, legacy shared staging, and Antigravity folders without touching .jsonl or symlink targets", async () => {
    const root = scratchDir("infinitary-close-sessions-");
    const taskFolder = join(root, "task-1");
    const sessionsDir = join(taskFolder, "sessions");
    const trashDir = join(root, "trash");
    const externalToken = join(root, "account", "antigravity-oauth-token");
    mkdirSync(join(externalToken, ".."), { recursive: true });
    writeFileSync(externalToken, "secret-token");

    const transcript = join(sessionsDir, "conv.jsonl");
    mkdirSync(join(sessionsDir, STAGED_FOLDER, "orphan-uuid", "runbook-skills"), {
      recursive: true,
    });
    writeFileSync(join(sessionsDir, STAGED_FOLDER, "orphan-uuid", "runbook-skills", "a.md"), "x");
    for (const legacy of SHARED_STAGING) {
      mkdirSync(join(sessionsDir, legacy), { recursive: true });
      writeFileSync(join(sessionsDir, legacy, "old.md"), "y");
    }
    const agyCliDir = join(sessionsDir, ANTIGRAVITY_FOLDER, "antigravity-cli");
    mkdirSync(join(agyCliDir, "conversations"), { recursive: true });
    writeFileSync(join(agyCliDir, "conversations", "c.pb"), "binary-cache");
    symlinkSync(externalToken, join(agyCliDir, "antigravity-oauth-token"));
    writeFileSync(transcript, '{"type":"turn"}\n');

    const deletes: Promise<void>[] = [];
    await removeClosedSessionFolders(taskFolder, trashDir, "task-1", (dir) =>
      deletes.push(rm(dir, { recursive: true, force: true })),
    );
    await Promise.all(deletes);

    expect(existsSync(join(sessionsDir, STAGED_FOLDER))).toBe(false);
    for (const legacy of SHARED_STAGING) expect(existsSync(join(sessionsDir, legacy))).toBe(false);
    expect(existsSync(join(sessionsDir, ANTIGRAVITY_FOLDER))).toBe(false);
    expect(readFileSync(transcript, "utf8")).toBe('{"type":"turn"}\n');
    expect(readFileSync(externalToken, "utf8")).toBe("secret-token");
  });

  it("never removes a staged or Antigravity folder currently held by a live session, and never follows a symlinked folder", async () => {
    const root = scratchDir("infinitary-close-held-");
    const taskFolder = join(root, "task-held");
    const sessionsDir = join(taskFolder, "sessions");
    const trashDir = join(root, "trash");
    mkdirSync(sessionsDir, { recursive: true });

    const liveStaging = await claimStagingFolder(sessionsDir);
    mkdirSync(liveStaging.dir, { recursive: true });
    writeFileSync(join(liveStaging.dir, "live.md"), "in use");
    const staleDir = join(sessionsDir, STAGED_FOLDER, "stale-uuid");
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(join(staleDir, "stale.md"), "unused");

    const agyDir = join(sessionsDir, ANTIGRAVITY_FOLDER);
    mkdirSync(agyDir, { recursive: true });
    writeFileSync(join(agyDir, "cache.pb"), "live cache");
    const releaseAgy = claimAntigravityHome(agyDir);

    const deletes: Promise<void>[] = [];
    try {
      await removeClosedSessionFolders(taskFolder, trashDir, "task-held", (dir) =>
        deletes.push(rm(dir, { recursive: true, force: true })),
      );
      await Promise.all(deletes);

      expect(existsSync(liveStaging.dir)).toBe(true);
      expect(existsSync(staleDir)).toBe(false);
      expect(existsSync(agyDir)).toBe(true);
    } finally {
      releaseAgy();
      await liveStaging.release();
    }

    // A symlinked `antigravity` directory is never followed or removed.
    const symlinkTask = join(root, "task-link");
    const symlinkSessions = join(symlinkTask, "sessions");
    const realTarget = join(root, "real-agy");
    mkdirSync(symlinkSessions, { recursive: true });
    mkdirSync(realTarget, { recursive: true });
    writeFileSync(join(realTarget, "keep.txt"), "intact");
    symlinkSync(realTarget, join(symlinkSessions, ANTIGRAVITY_FOLDER));

    await removeClosedSessionFolders(symlinkTask, trashDir, "task-link", () => {});
    expect(readFileSync(join(realTarget, "keep.txt"), "utf8")).toBe("intact");
  });
});
