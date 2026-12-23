import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { emberRing, waitForFirstmateIdle } from "./crew";
import { launchApp } from "./launch";
import { CANCEL_PROMPT_MARKER, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { expandDock, expectTaskMark, nowRow, taskKey } from "./rails";
import { readSavedData } from "./savedData";
import {
  backgroundPosture,
  WORK_POSTURE_MARKER,
  WORK_POSTURE_QUIET_MARKER,
} from "./scenarios/backgroundPosture";
import {
  appliedReport,
  CREW_POSTURES,
  CREW_POSTURES_PROMPT,
  crewPostures,
  type PosturedTask,
  REFUSED_GUIDANCE,
  SHEET_GUIDANCE,
  VENDOR,
  VENDOR_GUIDANCE,
} from "./scenarios/crewPostures";

test("a background job keeps both indicators active alongside a question; its exit and restart become captain-held idle", async () => {
  let app = await launchApp({ scenarios: [backgroundPosture], withMockProvider: true });
  try {
    const { page } = app;
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${WORK_POSTURE_MARKER}`);
    await input.press("Enter");
    const key = await taskKey(page, WORK_POSTURE_MARKER);
    const posture = () =>
      page.evaluate(
        async (key) => (await window.infinitary.tasks.board()).tasks.find((t) => t.key === key),
        key,
      );
    await expect.poll(async () => (await posture())?.activity, { timeout: 30_000 }).toBe("idle");
    await expect
      .poll(async () => (await posture())?.workPosture)
      .toEqual({ state: "active", reason: "job" });
    await expectTaskMark(page, key);
    await expect(page.locator('canvas[data-crew-layer="near"]')).toHaveAttribute(
      "aria-label",
      /1 working.*0 idle/,
    );
    const task = await posture();
    if (!task) throw new Error("missing task");
    expect(task.flags.needsYou).toBe(true);
    await expandDock(page, "activity");
    await expect(page.locator("[data-thread-working]")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("work-posture-background.png") });
    const worktreeDir = readSavedData(
      app.userDataDir,
      (db) =>
        (
          db.prepare("SELECT worktree_dir AS dir FROM tasks WHERE id = ?").get(task.id) as {
            dir: string;
          }
        ).dir,
    );
    writeFileSync(join(worktreeDir, ".posture-release"), "done");
    await expect
      .poll(async () => (await posture())?.workPosture)
      .toEqual({ state: "idle", reason: "captain" });
    await expectTaskMark(page, key);
    await expect(page.locator('canvas[data-crew-layer="near"]')).toHaveAttribute(
      "aria-label",
      /0 working.*1 idle/,
    );
    await page.screenshot({ path: test.info().outputPath("work-posture-captain.png") });
    const userDataDir = app.userDataDir;
    await app.close();
    app = await launchApp({ scenarios: [backgroundPosture], userDataDir, withMockProvider: true });
    await expectTaskMark(app.page, key);
    await expect(app.page.locator('canvas[data-crew-layer="near"]')).toHaveAttribute(
      "aria-label",
      /0 working.*1 idle/,
    );
    expect(
      (await app.page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
        (t) => t.key === key,
      )?.workPosture,
    ).toEqual({ state: "idle", reason: "captain" });
  } finally {
    await app.close();
  }
});

test("both visible indicators stay hot for a background job and cool when no work continues", async () => {
  const app = await launchApp({ scenarios: [backgroundPosture], withMockProvider: true });
  try {
    const { page } = app;
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${WORK_POSTURE_MARKER} ${WORK_POSTURE_QUIET_MARKER}`);
    await input.press("Enter");
    const key = await taskKey(page, `${WORK_POSTURE_MARKER} ${WORK_POSTURE_QUIET_MARKER}`);
    const task = () =>
      page.evaluate(
        async (key) => (await window.infinitary.tasks.board()).tasks.find((t) => t.key === key),
        key,
      );
    await expect.poll(async () => (await task())?.activity, { timeout: 30_000 }).toBe("idle");
    await expect
      .poll(async () => (await task())?.workPosture)
      .toEqual({ state: "active", reason: "job" });
    await expectTaskMark(page, key);
    await expect(page.locator('canvas[data-crew-layer="near"]')).toHaveAttribute(
      "aria-label",
      /1 working.*0 idle/,
    );
    await expect(nowRow(page, key).locator("[data-task-mark]")).toHaveAttribute(
      "data-task-wait",
      "job",
    );
    await expandDock(page, "activity");
    await waitForFirstmateIdle(page, 5_000);
    // INF-1777, the captain's plan: "when crewmate is waiting for a background command, it
    // should be orange" - banked ember inside the wait ring, its row an ember dot in the dashed ring.
    await expect.poll(async () => (await emberRing(page)).ember).toBeGreaterThan(0);
    await expect.poll(async () => (await emberRing(page)).ring).toBeGreaterThan(20);
    await page.screenshot({ path: test.info().outputPath("work-posture-active-orbit.png") });
    const row = await task();
    if (!row) throw new Error("missing task");
    const worktreeDir = readSavedData(
      app.userDataDir,
      (db) =>
        (
          db.prepare("SELECT worktree_dir AS dir FROM tasks WHERE id = ?").get(row.id) as {
            dir: string;
          }
        ).dir,
    );
    writeFileSync(join(worktreeDir, ".posture-release"), "done");
    await expect
      .poll(async () => (await task())?.workPosture)
      .toEqual({ state: "idle", reason: "inactive" });
    await expectTaskMark(page, key);
    await expect(page.locator('canvas[data-crew-layer="near"]')).toHaveAttribute(
      "aria-label",
      /0 working.*1 idle/,
    );
    await waitForFirstmateIdle(page, 5_000);
    // No work continues: the wait ring and the ember are gone.
    await expect.poll(async () => (await emberRing(page)).ember).toBe(0);
    // A collapsed dock's frame never paints, so the frame wait below needs Tasks shown.
    await expandDock(page, "now");
    await nowRow(page, key)
      .locator("[data-now-dot]")
      .evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
    await page.screenshot({ path: test.info().outputPath("work-posture-idle-orbit.png") });
  } finally {
    await app.close();
  }
});

/**
 * INA-462's approved fix reads each task's lane, live parts and newest report
 * once for the whole crew, so one task's move must show on it alone: every
 * check below reads the whole crew's board rows together.
 */
test("each task's status moves on its own while several work at once: guidance held and served, a declared wait, a part opening and closing", async () => {
  const app = await launchApp({ scenarios: [crewPostures], withMockProvider: true });
  try {
    const { page } = app;
    const input = promptInput(page);
    const crew = () =>
      page.evaluate(async (titles) => {
        const rows = (await window.infinitary.tasks.board()).tasks;
        return Object.fromEntries(
          Object.entries(titles).map(([name, title]) => [
            name,
            rows.find((row) => row.title === title),
          ]),
        );
      }, CREW_POSTURES);
    const postures = async () =>
      Object.fromEntries(
        Object.entries(await crew()).map(([name, row]) => [
          name,
          row?.status === "active" ? row.workPosture : row?.status,
        ]),
      );
    const idOf = async (name: PosturedTask) => {
      const id = (await crew())[name]?.id;
      if (!id) throw new Error(`No row for ${CREW_POSTURES[name]}`);
      return id;
    };
    const steer = async (name: PosturedTask, words: string) =>
      page.evaluate(
        async ([id, words]) => {
          await window.infinitary.task.steer(id, words);
        },
        [await idOf(name), words] as const,
      );
    const detail = async (name: PosturedTask) =>
      page.evaluate((id) => window.infinitary.tasks.detail(id), await idOf(name));
    const openParts = async () =>
      ((await detail("release")).parts ?? [])
        .filter((part) => part.status === "active")
        .map((part) => part.title);
    const reports = async (name: PosturedTask) =>
      (await detail(name)).events
        .filter((event) => event.kind === "report")
        .map((event) => event.text);
    const settled = { state: "idle", reason: "inactive" };
    const waiting = { ...settled, outside: VENDOR };
    const working = { state: "active", reason: "job" };

    await input.fill(CREW_POSTURES_PROMPT);
    await input.press("Enter");
    await expect
      .poll(postures, { timeout: 60_000 })
      .toEqual({ vendor: waiting, sheet: settled, release: settled, part: working });
    expect(await openParts()).toEqual([CREW_POSTURES.part]);
    await page.screenshot({ path: test.info().outputPath("crew-postures-at-work.png") });

    // The provider refuses the turn, so the guidance waits on its lane.
    await steer("sheet", REFUSED_GUIDANCE);
    const held = { state: "active", reason: "guidance", atProvider: "retrying" };
    await expect
      .poll(postures, { timeout: 30_000 })
      .toEqual({ vendor: waiting, sheet: held, release: settled, part: working });

    // Another lane is served, and its declared wait ends, while that one still waits.
    await steer("vendor", VENDOR_GUIDANCE);
    await expect
      .poll(postures, { timeout: 30_000 })
      .toEqual({ vendor: settled, sheet: held, release: settled, part: working });
    expect(await reports("vendor")).toContain(appliedReport(VENDOR_GUIDANCE));
    await page.screenshot({ path: test.info().outputPath("crew-postures-held.png") });

    // The provider answers again: the held guidance is served with the new.
    await steer("sheet", SHEET_GUIDANCE);
    await expect
      .poll(async () => (await reports("sheet")).join("\n"), { timeout: 30_000 })
      .toContain(REFUSED_GUIDANCE);
    await expect
      .poll(postures, { timeout: 30_000 })
      .toEqual({ vendor: settled, sheet: settled, release: settled, part: working });

    await waitForFirstmateIdle(page);
    await input.fill(`${CANCEL_PROMPT_MARKER}${CREW_POSTURES.part}`);
    await input.press("Enter");
    await expect
      .poll(postures, { timeout: 30_000 })
      .toEqual({ vendor: settled, sheet: settled, release: settled, part: "dropped" });
    expect(await openParts()).toEqual([]);
    await page.screenshot({ path: test.info().outputPath("crew-postures-part-closed.png") });
  } finally {
    await app.close();
  }
});
