import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import type { CrewStatusEntry } from "../../src/core/pi/crewTools";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import type { ScriptedCall } from "../helpers/scriptedCalls";
import { emberRing, waitForFirstmateIdle } from "./crew";
import { seedRepo } from "./githubStub";
import { launchApp } from "./launch";
import { CANCEL_PROMPT_MARKER, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { served, sinceLastUser } from "./providerRequest";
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
  CREW_PROJECT_ID,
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
 * once for the whole crew, so one task's move must show on it alone. A task's
 * lane and report show in the whole crew's board rows, read together; its live
 * parts show in the crew status the first mate is served.
 */
test("each task's status moves on its own while several work at once: guidance held and served, a declared wait, a review and a part opening and closing", async () => {
  const userDataDir = scratchDir("infinitary-crew-postures-");
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: CREW_PROJECT_ID,
    name: "exports",
    path: seedRepo(userDataDir).repoDir,
    runsOn: null,
  });
  db.close();
  const app = await launchApp({ scenarios: [crewPostures], userDataDir, withMockProvider: true });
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
    /**
     * A write redraws its own row at once and the whole crew's in a later pass, so a poll of the rows
     * can pass before one task's guidance shows on another. The counts read every task in one
     * projection when asked, so they are asked once the rows match, never polled.
     */
    const workingAndIdle = async () => {
      const { working, idle } = await page.evaluate(() => window.infinitary.crew.counts());
      return { working, idle };
    };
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
    /** The first mate's scripted call, and what the app answered it with. */
    const firstmateCalls = async (words: string, call: ScriptedCall) => {
      const { mockProvider } = app;
      if (!mockProvider) throw new Error("The first mate's calls need the mock provider");
      await waitForFirstmateIdle(page);
      const turn = mockProvider.scriptFirstmateTurn(
        served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
        [call],
      );
      await input.fill(words);
      await input.press("Enter");
      await expect.poll(turn.outcome, { timeout: 30_000 }).toMatchObject({ state: "closed" });
      // The outcome keeps only a result's start; the request that carried it holds it whole.
      return mockProvider
        .requestBodies()
        .map(sinceLastUser)
        .flatMap(({ user, results }) => (user.includes(words) ? results : []))
        .at(-1);
    };
    /** The tasks the app tells the first mate have a review open, each with that review's key. */
    const openReviews = async (words: string) => {
      const status = await firstmateCalls(words, { name: "crew_status", args: {} });
      const crew = JSON.parse(status ?? "[]") as CrewStatusEntry[];
      expect(crew.map(({ title }) => title)).toContain(CREW_POSTURES.release);
      return crew.flatMap(({ title, review }) => {
        const key = review?.match(/^review open \(([^)]+)\)/)?.[1];
        return key ? [{ title, key }] : [];
      });
    };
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
    expect(await workingAndIdle()).toEqual({ working: 2, idle: 2 });

    // Another lane is served, and its declared wait ends, while that one still waits.
    await steer("vendor", VENDOR_GUIDANCE);
    await expect
      .poll(postures, { timeout: 30_000 })
      .toEqual({ vendor: settled, sheet: held, release: settled, part: working });
    expect(await workingAndIdle()).toEqual({ working: 2, idle: 2 });
    expect(await reports("vendor")).toContain(appliedReport(VENDOR_GUIDANCE));
    await page.screenshot({ path: test.info().outputPath("crew-postures-held.png") });

    // The provider answers again, so the held guidance is served too.
    await steer("sheet", SHEET_GUIDANCE);
    await expect
      .poll(() => reports("sheet"), { timeout: 30_000 })
      .toContain(appliedReport(REFUSED_GUIDANCE));
    await expect
      .poll(postures, { timeout: 30_000 })
      .toEqual({ vendor: settled, sheet: settled, release: settled, part: working });

    // The first mate's status reads every task's live children at once.
    expect(await openReviews("who is under review?")).toEqual([]);
    const reviewTitle = `Review: ${CREW_POSTURES.release}`;
    await firstmateCalls("have the release reviewed", {
      name: "spawn_crewmate",
      args: {
        title: reviewTitle,
        goal: "The release is reviewed.",
        user_words: "have the release reviewed",
        shape: { review_of: await idOf("release") },
      },
    });
    const review = await taskKey(page, reviewTitle);
    expect(await openReviews("who is under review now?")).toEqual([
      { title: CREW_POSTURES.release, key: review },
    ]);
    await waitForFirstmateIdle(page);
    await input.fill(`${CANCEL_PROMPT_MARKER}${reviewTitle}`);
    await input.press("Enter");
    await expect
      .poll(async () => (await detail("release")).parts?.map((part) => [part.title, part.status]))
      .toContainEqual([reviewTitle, "dropped"]);
    expect(await openReviews("who is still under review?")).toEqual([]);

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
