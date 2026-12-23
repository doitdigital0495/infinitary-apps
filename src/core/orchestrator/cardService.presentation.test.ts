import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setup } from "../../../tests/helpers/cardServiceHarness";
import { seedTask } from "../tasks/seedTask";

/**
 * INA-465: a broadcast of the stack asks for a presentation pass only when the
 * stack moved (`presentationChanged`). INA-462 found every one asking, moved or
 * not; without that catch-all, a change the stack compares must reach the board
 * on every path a card takes. A thread's broadcast asks for its own pass.
 */

const note = {
  id: "export-route",
  title: "The export takes the queue",
  body: "<p>Both routes work today; the queue keeps its order.</p>",
  actions: [],
};

function world() {
  const f = setup();
  seedTask(f.tasks, { id: "t1", title: "Pick the export route", status: "running" });
  const moved = vi.fn();
  const cards = f.make(undefined, undefined, { presentationChanged: moved });
  const id = cards.emitCrewmateCard("t1", note, "Pick the export route", "model");
  cards.closeOut({ kind: "crewmate", taskId: "t1" }, "report");
  vi.runAllTimers();
  moved.mockClear();
  f.pushes.length = 0;
  return { ...f, cards, id, moved };
}

describe("what tells the board a card moved", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("says nothing for a broadcast that moved no card, which still goes out", () => {
    const { cards, moved, pushes } = world();
    cards.scheduleBroadcast();
    vi.runAllTimers();
    expect(pushes).toHaveLength(1);
    expect(moved).not.toHaveBeenCalled();
    cards.dispose();
  });

  it("says a note the host published at once went up", () => {
    const { cards, moved, pushes } = world();
    cards.addRecordedFirstmateNote({ title: "Welcome", body: "<p>Ask me anything.</p>" }, () => {});
    expect(pushes).toHaveLength(1);
    vi.runAllTimers();
    expect(moved).toHaveBeenCalledTimes(1);
    cards.dispose();
  });

  // The task's posture reads the newest version (`idleCardFacts`), so a note its
  // crewmate turned into a question holds the task for an answer before it is shown.
  it("says a revision held for its author's turn end moved, while the stack shows the version before it", () => {
    const { cards, id, moved } = world();
    cards.emitCrewmateCard(
      "t1",
      {
        ...note,
        title: "Which route should the export take?",
        actions: [
          { id: "queue", label: "Through the queue", default: true },
          { id: "direct", label: "Directly" },
        ],
      },
      "Pick the export route",
      "model",
    );
    vi.runAllTimers();
    expect(cards.snapshot().find((card) => card.id === id)?.title).toBe(note.title);
    expect(moved).toHaveBeenCalledTimes(1);
    cards.dispose();
  });
});
