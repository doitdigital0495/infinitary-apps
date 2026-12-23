import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { askingAhead as fixture } from "../../../tests/helpers/askAheadService";

/**
 * Asking ahead (INF-7339 piece 3, the plan's "Done when"): a crewmate names
 * the calls its job needs before it makes them; nothing runs, and the
 * captain's Allow for this task keeps one yes per row it leaves ticked.
 */
const rowsOf = (answer: { data?: Record<string, unknown> }) =>
  answer.data?.rows as { state: string; ask?: string; covers?: string; why?: string }[];

describe("asking ahead (INF-7339 piece 3)", () => {
  it("keeps three rows on the task's card without running any, and the yes on two runs their calls with no card while the third still asks", async () => {
    const f = fixture();
    const answer = await f.ahead([
      f.row("POST", "/repos/octo/meterlab/issues"),
      f.row("PUT", "/repos/octo/meterbox/contents/total.txt"),
      f.row("DELETE", "/repos/octo/meterbox"),
    ]);
    expect(answer.refused).toBeUndefined();
    const rows = rowsOf(answer);
    expect(rows.map((one) => one.state)).toEqual(["asking", "asking", "asking"]);
    expect(rows.map((one) => one.covers)).toEqual([
      "adds and changes in octo/meterlab",
      "adds and changes in octo/meterbox",
      "DELETE requests to octo/meterbox itself",
    ]);
    expect(f.writes).toEqual([]);
    expect([...f.kept.values()].map((ask) => ask.ahead !== undefined)).toEqual([true, true, true]);
    // No signature at the top: an older build refuses the click instead of running the example.
    expect([...f.kept.values()].map((ask) => ask.signature)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(f.presented).toEqual(rows.map((one) => one.ask));

    const [first, second, third] = rows.map((one) => one.ask as string);
    for (const id of [first, second]) {
      const sent = await f.service.sendAsk("task-1", id as string, "task");
      expect(sent.outcome).toEqual({ kind: "allowed" });
      expect(sent.allowance?.words).toBeDefined();
    }
    expect((await f.service.sendAsk("task-1", third as string, "deny")).outcome.kind).toBe(
      "refused",
    );
    expect(f.writes).toEqual([]);
    expect(f.allowances.get("task-1")?.map((one) => one.words)).toEqual([
      "adds and changes in octo/meterlab",
      "adds and changes in octo/meterbox",
    ]);

    const asksBefore = f.kept.size;
    expect(await f.call("POST", "/repos/octo/meterlab/issues")).not.toHaveProperty("refused");
    expect(await f.call("PUT", "/repos/octo/meterbox/contents/day.txt")).not.toHaveProperty(
      "refused",
    );
    expect(f.kept.size).toBe(asksBefore);
    expect((await f.call("DELETE", "/repos/octo/meterbox")).refused).toBe("refused");
    const ordinary = [...f.kept.values()].at(-1);
    expect(ordinary?.ahead).toBeUndefined();
    expect(ordinary?.signature).toBeDefined();
    expect(f.writes).toEqual([
      "task-1 POST /repos/octo/meterlab/issues",
      "task-1 PUT /repos/octo/meterbox/contents/day.txt",
    ]);
  });

  it("answers a row a yes already covers at once, and one an earlier row names as the same", async () => {
    const f = fixture();
    await f.call("POST", "/repos/octo/meterlab/issues");
    const ask = [...f.kept.values()].at(-1) as IntegrationAsk;
    await f.service.sendAsk("task-1", ask.id, "task");
    const asksBefore = f.kept.size;
    const rows = rowsOf(
      await f.ahead([
        f.row("POST", "/repos/octo/meterlab/issues"),
        f.row("PUT", "/repos/octo/meterbox/contents/a.txt"),
        f.row("PUT", "/repos/octo/meterbox/contents/b.txt"),
      ]),
    );
    expect(rows).toMatchObject([
      { state: "allowed", covers: "adds and changes in octo/meterlab" },
      { state: "asking" },
      { state: "same", as: 2 },
    ]);
    expect(f.kept.size).toBe(asksBefore + 1);
  });

  it("refuses a row whose action is Off and keeps the others", async () => {
    const f = fixture();
    f.service.configure("github", { actions: { create_issue: false } });
    const rows = rowsOf(
      await f.ahead([
        f.row("POST", "/repos/octo/meterlab/issues"),
        { name: "GitHub", action: "read", input: { path: "/repos/octo/meterlab" }, reason: "x" },
      ]),
    );
    expect(rows[0]).toMatchObject({ state: "refused" });
    expect(rows[0]?.why).toContain("off");
    expect(f.kept.size).toBe(1);
  });

  it("keeps nothing for a malformed list: no reason, an empty list, or more rows than a task keeps", async () => {
    const f = fixture();
    const nine = Array.from({ length: 9 }, (_, index) =>
      f.row("POST", `/repos/octo/meter${index}/issues`),
    );
    for (const rows of [
      [{ name: "GitHub", action: "write", input: { method: "POST", path: "/user/repos" } }],
      [],
      nine,
      { name: "GitHub" },
    ])
      expect((await f.ahead(rows)).refused).toBe("invalid");
    expect(f.kept.size).toBe(0);
  });

  it("refuses a task that reads words strangers can write", async () => {
    const f = fixture({ reader: true });
    const answer = await f.ahead([f.row("POST", "/repos/octo/meterlab/issues")]);
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain("cannot ask ahead");
    expect(f.kept.size).toBe(0);
  });

  it("keeps a row's yes only on Allow for this task, and never runs it", async () => {
    const f = fixture();
    const [row] = rowsOf(await f.ahead([f.row("POST", "/repos/octo/meterlab/issues")]));
    const sent = await f.service.sendAsk("task-1", row?.ask as string, "once");
    expect(sent.outcome.kind).toBe("refused");
    expect(sent.allowance).toBeUndefined();
    expect(f.writes).toEqual([]);
    expect(f.allowances.get("task-1")).toBeUndefined();
  });

  // The plan's rule: a yes binds what ends it, so the click checks the action and the row's scope again.
  it("keeps no yes and runs nothing when the action was turned Off after the row was asked", async () => {
    const f = fixture();
    const [row] = rowsOf(await f.ahead([f.row("POST", "/repos/octo/meterlab/issues")]));
    f.service.configure("github", { actions: { create_issue: false } });
    const sent = await f.service.sendAsk("task-1", row?.ask as string, "task");
    expect(sent.outcome.kind).toBe("refused");
    expect(sent.allowance).toBeUndefined();
    expect(f.allowances.get("task-1")).toBeUndefined();
    expect(f.writes).toEqual([]);
  });

  it("keeps no yes and runs nothing when the row's example no longer names the scope it was asked for", async () => {
    const f = fixture();
    const [row] = rowsOf(await f.ahead([f.row("POST", "/repos/octo/meterlab/issues")]));
    const ask = f.kept.get(row?.ask as string) as IntegrationAsk;
    ask.input = JSON.stringify({ method: "POST", path: "/repos/octo/meterbox/issues", body: "{}" });
    const sent = await f.service.sendAsk("task-1", ask.id, "task");
    expect(sent.outcome).toMatchObject({ kind: "refused" });
    expect(sent.allowance).toBeUndefined();
    expect(f.allowances.get("task-1")).toBeUndefined();
    expect(f.writes).toEqual([]);
  });
});
