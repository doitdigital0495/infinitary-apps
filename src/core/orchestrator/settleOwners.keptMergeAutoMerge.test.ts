/**
 * The captain's kept merge approval (FI3-304) on a branch with GitHub's
 * merge queue: the click turns on auto-merge instead of adding the pull
 * request to the queue, a version a person or the project's own automation
 * took out on purpose is held without being sent again, and the auto-merge
 * the app turned on goes off when a repair waits on its assessment.
 * Each case drives a real CrewSupervisor through the crew harness
 * (tests/helpers/crewHarness.ts) and reads what it answers and the record.
 * The kept merge fixture (tests/helpers/crewHarnessGit.ts) is a real project
 * folder.
 */

import { describe, expect, it, vi } from "vitest";
import { fakeCrewTimersEachTest, settleLines, tick } from "../../../tests/helpers/crewHarness";
import {
  APPROVED,
  approved,
  REPAIRED,
  repair,
  repairTurn,
} from "../../../tests/helpers/crewHarnessGit";
import { ForgeError } from "../forge";
import { keptFeedLine } from "./mergeAuthorization";
import { Ticker } from "./ticker";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

describe("CrewSupervisor", () => {
  describe("the captain's kept merge approval on GitHub's merge queue", () => {
    // Intent: the captain's ask that a kept merge on a branch with GitHub's
    // merge queue turns on auto-merge instead of re-adding the pull request,
    // and never re-adds one a release train took out of the queue.
    it("turns on auto-merge on a GitHub merge-queue branch, holds a version the project took out on purpose without sending it again, refuses an answer to it, tells it once however often the project takes it out again, and closes when the project puts it back and GitHub merges it", async () => {
      const harness = await approved();
      const ticker = new Ticker({
        now: () => Date.now(),
        timers: { repeat: () => 0, cancel: () => {} },
      });
      harness.supervisor.watch.startWatchdog(ticker);
      harness.forge.useAutoMerge();
      harness.supervisor.cardActions.act(harness.card.id, "merge");
      await vi.waitFor(() =>
        expect(harness.authorization()).toMatchObject({
          status: "standing",
          waiting: { on: "host-queue", head: APPROVED },
          handed: { head: APPROVED },
        }),
      );
      expect(harness.forge.autoMerges).toEqual([APPROVED]);
      expect(harness.forge.merges).toEqual([]);
      harness.forge.takeOut();
      vi.setSystemTime((harness.authorization()?.retryAt ?? 0) + 1);
      ticker.tick();
      await vi.waitFor(() =>
        expect(harness.authorization()).toMatchObject({
          status: "standing",
          waiting: { on: "host-held", head: APPROVED },
        }),
      );
      expect(harness.authorization()?.handed?.held).toBeGreaterThan(0);
      expect(settleLines(harness.tasks, harness.taskId)).toContain(
        keptFeedLine("host-held", "GitHub"),
      );
      const told = `took ${APPROVED} out of the merge queue of its branch on purpose`;
      await vi.waitFor(() =>
        expect(harness.ops.filter((line) => line.includes(told))).toHaveLength(1),
      );
      // Only the project puts it back: its crewmate is asked for nothing.
      expect(
        [...harness.crewmate.promptCalls, ...harness.crewmate.steers.map((steer) => steer.text)]
          .join("\n")
          .includes("on purpose"),
      ).toBe(false);
      await repairTurn(harness, async () => {
        const said = await harness.declare({
          declaration: {
            headSha: APPROVED,
            verdict: "answered",
            check: "merge queue",
            evidence: "The release train froze the queue; nothing in the change is at fault.",
          },
        });
        expect(said).toContain(
          `Answer refused: a person or the project's own automation took ${APPROVED} out of the merge queue on purpose`,
        );
      });
      vi.setSystemTime((harness.authorization()?.retryAt ?? 0) + 1);
      ticker.tick();
      await vi.waitFor(() => expect(harness.forge.queueReads).toBeGreaterThan(2));
      await vi.waitFor(() =>
        expect(harness.authorization()?.waiting).toMatchObject({ on: "host-held" }),
      );
      expect(harness.forge.autoMerges).toEqual([APPROVED]);
      expect(harness.forge.sends).toBe(1);
      // The project's own automation turned auto-merge on again once its train left.
      harness.forge.armed = "other";
      harness.forge.out = undefined;
      vi.setSystemTime((harness.authorization()?.retryAt ?? 0) + 1);
      ticker.tick();
      await vi.waitFor(() =>
        expect(harness.authorization()?.waiting).toMatchObject({ on: "host-queue" }),
      );
      expect(harness.authorization()?.handed?.held).toBeGreaterThan(0);
      // The review of this change: the train freezes the queue again, and
      // the version held out once is not told again.
      const heldLines = () =>
        settleLines(harness.tasks, harness.taskId).filter(
          (line) => line === keptFeedLine("host-held", "GitHub"),
        );
      expect(heldLines()).toHaveLength(1);
      harness.forge.takeOut();
      vi.setSystemTime((harness.authorization()?.retryAt ?? 0) + 1);
      ticker.tick();
      await vi.waitFor(() =>
        expect(harness.authorization()?.waiting).toMatchObject({ on: "host-held" }),
      );
      expect(harness.ops.filter((line) => line.includes(told))).toHaveLength(1);
      expect(heldLines()).toHaveLength(1);
      harness.forge.armed = "other";
      harness.forge.out = undefined;
      vi.setSystemTime((harness.authorization()?.retryAt ?? 0) + 1);
      ticker.tick();
      await vi.waitFor(() =>
        expect(harness.authorization()?.waiting).toMatchObject({ on: "host-queue" }),
      );
      harness.forge.queueMerges();
      vi.setSystemTime((harness.authorization()?.retryAt ?? 0) + 1);
      ticker.tick();
      await vi.waitFor(() =>
        expect(harness.tasks.get(harness.taskId)).toMatchObject({
          status: "done",
          closedReason: "merged",
        }),
      );
      expect(harness.forge.autoMerges).toEqual([APPROVED]);
      expect(harness.forge.sends).toBe(1);
      harness.supervisor.disposeAll();
    });

    /**
     * A click on a merge card whose checks still run, so the app makes the
     * first send later on its own. `referenced` is a card naming a reviewed
     * pull request, which merges by a route of its own (`MergeReviews`).
     */
    async function sendLater(harness: Awaited<ReturnType<typeof approved>>) {
      harness.forge.states = ["pending"];
      harness.supervisor.cardActions.act(harness.card.id, "merge");
      await vi.waitFor(() =>
        expect(harness.authorization()?.waiting).toMatchObject({ on: "checks" }),
      );
      // A reviewed pull request's crewmate is still in its turn, which a
      // kept merge waits out.
      harness.crewmate.finishPrompt();
      await tick();
      harness.forge.states = ["success"];
      // A checks wait has no timer of its own on every route: the run the
      // check watch would start is asked for directly.
      return () => harness.supervisor.settling.kept.runMergeAuthorization(harness.taskId);
    }
    const routes = [
      { route: "the task's own pull request", referenced: false },
      { route: "a reviewed pull request", referenced: true },
    ];

    // Intent (the task's goal, from MIKO-1249): a version the queue holds is
    // recorded as the queue's even while GitHub reads it as computing.
    it.each(routes)(
      "records a version already queued as handed over while GitHub reads $route as computing",
      async ({ referenced }) => {
        const harness = await approved({ referenced });
        harness.forge.useAutoMerge();
        const next = await sendLater(harness);
        harness.forge.inQueue = true;
        harness.forge.readiness = "computing";
        next();
        await vi.waitFor(() =>
          expect(harness.authorization()).toMatchObject({
            waiting: { on: "host-queue", head: APPROVED },
            handed: { head: APPROVED },
          }),
        );
        expect(harness.forge.autoMerges).toEqual([]);
        harness.supervisor.disposeAll();
      },
    );

    // Intent: a first read that fails leaves the kept approval waiting on a
    // typed reason with a next try, as any other failed read of the merge does.
    it.each(
      routes.flatMap((route) =>
        (["sign-in", "refused"] as const).map((failure) => ({ ...route, failure })),
      ),
    )(
      "waits on $failure when the first queue read of $route fails that way",
      async ({ referenced, failure }) => {
        const harness = await approved({ referenced });
        harness.forge.useAutoMerge();
        const next = await sendLater(harness);
        harness.forge.queuePlaceBeforeSend = async () => {
          throw new ForgeError(failure, "GitHub did not answer the queue read");
        };
        const before = Date.now();
        next();
        await vi.waitFor(() =>
          expect(harness.authorization()?.waiting).toMatchObject({ on: failure }),
        );
        expect(harness.authorization()?.retryAt).toBeGreaterThan(before);
        expect(harness.forge.autoMerges).toEqual([]);
        harness.supervisor.disposeAll();
      },
    );

    // Intent (the task's goal, from MIKO-1249): a removal read before the
    // kept approval's first send is kept on the approval, so it waits instead
    // of re-adding the version, and the crewmate's answer finds it.
    it.each(
      routes.flatMap((route) =>
        (
          [
            { out: "host", wait: "host-removed", kept: "removed", sends: [APPROVED] },
            { out: "taken-out", wait: "host-held", kept: "held", sends: [] },
          ] as const
        ).map((removal) => ({ ...route, ...removal })),
      ),
    )(
      "waits as $wait on $route removed before its first send, and an answer sends it only after GitHub's own removal",
      async ({ referenced, out, wait, kept, sends }) => {
        const harness = await approved({ referenced });
        harness.forge.useAutoMerge();
        const next = await sendLater(harness);
        harness.forge.out = out;
        next();
        await vi.waitFor(() =>
          expect(harness.authorization()?.waiting).toMatchObject({ on: wait, head: APPROVED }),
        );
        expect(harness.authorization()?.handed).toMatchObject({ head: APPROVED });
        expect(harness.authorization()?.handed?.[kept]).toBeGreaterThan(0);
        expect(harness.forge.autoMerges).toEqual([]);
        // The answer is declared after the removal was read.
        vi.setSystemTime((harness.authorization()?.handed?.at ?? 0) + 1);
        await repairTurn(harness, async () => {
          await harness.declare({
            declaration: {
              headSha: APPROVED,
              verdict: "answered",
              check: "merge queue",
              evidence: "The queue's group failed on another change; nothing here is at fault.",
            },
          });
        });
        next();
        await vi.waitFor(() =>
          expect(harness.authorization()?.waiting).toMatchObject({
            on: sends.length ? "host-queue" : wait,
          }),
        );
        expect(harness.forge.autoMerges).toEqual(sends);
        harness.supervisor.disposeAll();
      },
    );

    // Intent: auto-merge stays on across a push, so a repair waiting on its
    // assessment, a version nobody approved yet, must not be merged by the
    // auto-merge the app turned on for the approved one.
    it("turns off the app's own auto-merge while a repair waits on its assessment, and tries again after a hiccup", async () => {
      const harness = await approved();
      harness.forge.useAutoMerge();
      harness.supervisor.cardActions.act(harness.card.id, "merge");
      await vi.waitFor(() =>
        expect(harness.authorization()?.waiting).toMatchObject({ on: "host-queue" }),
      );
      expect(harness.forge.armed).toBe("own");
      harness.forge.offRefusal = new ForgeError(
        "transient",
        "GitHub answered 502 to POST /graphql",
      );
      await repairTurn(harness, async () => {
        harness.forge.headSha = REPAIRED;
        await harness.declare(repair("unknown"));
      });
      await vi.waitFor(() =>
        expect(harness.authorization()?.waiting).toMatchObject({ on: "transient" }),
      );
      expect(harness.forge.armed).toBe("own");
      await harness.supervisor.settling.kept.runMergeAuthorization(harness.taskId);
      await vi.waitFor(() =>
        expect(harness.authorization()?.waiting).toMatchObject({ on: "evidence" }),
      );
      expect(harness.forge.armed).toBeUndefined();
      expect(harness.forge.turnedOff).toBe(1);
      expect(harness.forge.autoMerges).toEqual([APPROVED]);
      expect(harness.forge.merges).toEqual([]);
      // The assessment itself starts as before.
      await vi.waitFor(() => expect(harness.reviewer.promptCalls).toHaveLength(1));
      await harness.supervisor.disposeAll();
    });
  });
});
