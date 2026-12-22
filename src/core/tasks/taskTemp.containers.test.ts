import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { holdsMount, takeBackFolders } from "./containerFiles";
import {
  ownedTempUnsafe,
  provisionTaskTemp,
  removeOwnedTempFolder,
  TEMP_DIR_NAME,
} from "./taskTemp";

vi.mock("./containerFiles", () => ({ holdsMount: vi.fn(), takeBackFolders: vi.fn() }));

/**
 * A finished task kept about 36 GB of rootless Docker storage, whose folders
 * its account may not open, under "a volume is still mounted" (INA-415).
 * An account cannot make another's folder without a container's tools, so
 * here its own reads as another's; `taskTemp.integration.test.ts` makes a
 * real one.
 */
describe.runIf(process.platform !== "win32" && process.geteuid?.() !== 0)(
  "a closed task's temporary folder holding a container user's folder",
  () => {
    const closed: string[] = [];
    afterEach(() => {
      vi.restoreAllMocks();
      vi.mocked(takeBackFolders).mockReset();
      // Left closed, a folder stops the sweep of old scratch folders at the next run's start.
      for (const folder of closed.splice(0)) if (existsSync(folder)) chmodSync(folder, 0o700);
    });

    function holdingStorage(mounted: boolean) {
      const root = scratchDir("infinitary-task-temp-containers-");
      const folder = join(root, "task");
      provisionTaskTemp(folder);
      const data = join(folder, TEMP_DIR_NAME, "volumes", "db");
      mkdirSync(data, { recursive: true });
      writeFileSync(join(data, "base"), "rows");
      chmodSync(data, 0o000);
      closed.push(data);
      const own = process.geteuid?.() ?? 0;
      vi.spyOn(process as { geteuid: () => number }, "geteuid").mockReturnValue(own + 1);
      vi.mocked(holdsMount).mockResolvedValue(mounted);
      const trash = join(root, "trash");
      const deletes: Promise<void>[] = [];
      const remove = () =>
        removeOwnedTempFolder(folder, trash, "task", (dir) =>
          deletes.push(rm(dir, { recursive: true, force: true })),
        );
      return { data, trash, deletes, remove };
    }

    it("goes once the folder is taken back", async () => {
      const task = holdingStorage(false);
      vi.mocked(takeBackFolders).mockImplementation(async () => chmodSync(task.data, 0o700));
      expect(await task.remove()).toEqual({ status: "removed", bytes: 4 });
      await Promise.all(task.deletes);
      expect(readdirSync(task.trash)).toEqual([]);
    });

    it("stays whole and says why when the folder could not be taken back", async () => {
      const task = holdingStorage(false);
      expect(await task.remove()).toEqual({
        status: "pending",
        bytes: 0,
        reason:
          "files inside belong to other accounts, as container storage does, and could not be taken back",
      });
      chmodSync(task.data, 0o700);
      expect(readdirSync(task.data)).toEqual(["base"]);
    });

    it("is not touched while a volume is mounted where this account cannot look", async () => {
      const task = holdingStorage(true);
      expect(await task.remove()).toMatchObject({ reason: "a volume is still mounted" });
      expect(takeBackFolders).not.toHaveBeenCalled();
    });

    /**
     * The volume keeps the folder (docs/task-retention.md): one mounted from
     * the same disk shares its device and may belong to this account whole,
     * so nothing a walk sees tells it from the task's own files.
     */
    it("is left as it was while a folder of the same disk is mounted in it", async () => {
      const root = scratchDir("infinitary-task-temp-same-disk-");
      const folder = join(root, "task");
      provisionTaskTemp(folder);
      const volume = join(folder, TEMP_DIR_NAME, "volume");
      mkdirSync(volume);
      writeFileSync(join(volume, "backup"), "rows");
      chmodSync(volume, 0o500);
      closed.push(volume);
      vi.mocked(holdsMount).mockResolvedValue(true);
      const trash = join(root, "trash");
      expect(await ownedTempUnsafe(folder)).toBe(true);
      expect(await removeOwnedTempFolder(folder, trash, "task", () => {})).toMatchObject({
        reason: "a volume is still mounted",
      });
      expect(statSync(volume).mode & 0o777).toBe(0o500);
      expect(readdirSync(volume)).toEqual(["backup"]);
      expect(existsSync(trash)).toBe(false);
    });
  },
);
