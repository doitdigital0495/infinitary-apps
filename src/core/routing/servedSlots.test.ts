import { expect, it } from "vitest";
import { freshDatabase, rowsRead } from "../../../tests/helpers/database";
import { DecisionStore } from "../storage/decisionStore";
import { servedSlots } from "./router";

// INF-2186: the board's tier read decoded every historical routing decision.
it("reads only the latest chosen slot per requested task, not its routing history", () => {
  const db = freshDatabase();
  const decisions = new DecisionStore(db);
  const taskIds = ["waits", "places"];
  const served = "medium" as const;
  try {
    for (let turn = 0; turn < 40; turn += 1)
      for (const taskId of taskIds)
        decisions.recordRouting({
          taskId,
          provider: "openai-codex",
          model: "gpt-6.1-sol",
          bucket: "high",
          served,
          rule: "R8",
          reasons: ["Serve the task at its available slot."],
        });
    // A later attempt that chose nothing did not change what the crewmate was served.
    for (const taskId of taskIds)
      decisions.recordRouting({
        taskId,
        provider: null,
        model: null,
        bucket: "high",
        served: null,
        rule: "R8",
        reasons: ["No eligible account."],
      });
    let slots: ReturnType<typeof servedSlots> = new Map();
    const reads = rowsRead(db, () => {
      slots = servedSlots(decisions, [...taskIds, "never-routed"]);
    });
    expect(slots).toEqual(new Map(taskIds.map((id) => [id, served])));
    console.info(
      JSON.stringify({ intent: "INF-2186 served slots", histories: 40, reads, slots: [...slots] }),
    );
    expect(reads).toBe(slots.size);
  } finally {
    db.close();
  }
});

// INA-462: a routing row's saved facts run past 100 KB, and parsing each
// shown task's to answer its slot was a third of a second on a long record.
// Facts that no longer parse show a read that opened them: it throws.
it("answers a slot without opening the row's saved facts", () => {
  const db = freshDatabase();
  const decisions = new DecisionStore(db);
  try {
    decisions.recordRouting({
      taskId: "waits",
      provider: "openai-codex",
      model: "gpt-6.1-sol",
      bucket: "high",
      served: "medium",
      rule: "R8",
      reasons: ["Serve the task at its available slot."],
    });
    db.prepare(
      "UPDATE decisions SET facts_json = '{\"candidates\":[' WHERE task_id = 'waits'",
    ).run();
    expect(() => decisions.latestChosen("waits")).toThrow("malformed JSON");
    expect(servedSlots(decisions, ["waits"])).toEqual(new Map([["waits", "medium"]]));
  } finally {
    db.close();
  }
});
