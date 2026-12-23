import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { api, model, placedWorldHooks, world } from "../../../tests/helpers/placedWorld";

// Intent: INA-512. A work computer killed before a tool completion reached its
// disk lost that completion's number, and the home then refused every later
// event of the task: it never caught up again, over any restart of either app,
// and its messages stayed held. Real home, computer, paired connection and Pi;
// only the model endpoint stands in.
// Integration: three app starts over loopback, inside the placed world's 10 s budget.
vi.setConfig({ testTimeout: 10_000 });
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
placedWorldHooks({ now: Date.now, reset: () => {} });

const TASK = "t-lost-number";
const heard = (text: string) => JSON.stringify(api.requests).includes(text);

it("catches up after a home restart and reads its message, though one completion number is lost", async () => {
  const at = await world();
  model([{ text: "Started on the footer." }]);
  await at.start(TASK);
  await expect.poll(() => at.home().tasks.get(TASK)?.activity).toBe("idle");

  await at.stopComputer();
  // What the kill leaves: the number is spent, and no file holds it.
  const completions = new Database(join(at.dataDir, "tasks", TASK, "completions.sqlite"));
  expect(completions.prepare("UPDATE cursors SET sequence = sequence + 1").run().changes).toBe(1);
  completions.close();
  await at.restartComputer();
  await at.inReach(TASK);

  model([{ tools: [{ name: "report", args: { text: "The header is done." } }] }]);
  await at.home().supervisor.steer.steerCrewmate(TASK, "Now do the header too.");
  await expect
    .poll(() =>
      at
        .home()
        .tasks.timeline(TASK)
        .some((entry) => entry.text.includes("header is done")),
    )
    .toBe(true);

  await at.restartHome();
  // A window of its own, so a task that stays refused fails here and not at the test's budget.
  await expect.poll(() => at.home().placed.ready(at.deviceId, TASK), { timeout: 5_000 }).toBe(true);
  await at.home().supervisor.steer.steerCrewmate(TASK, "Go on with the sidebar.");
  await expect.poll(() => heard("Go on with the sidebar.")).toBe(true);
  await expect.poll(() => at.home().tasks.get(TASK)?.activity).toBe("idle");
});
