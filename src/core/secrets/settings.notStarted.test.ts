import {
  SECRET_APPROVAL_CARD_WORDS,
  SECRET_NOT_STARTED_CARD,
  SECRETS_WORDS,
} from "@shared/secrets";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commandElsewhere,
  enrolled,
  type Fixture,
  fixture,
  scriptFolder,
  signRows,
} from "./settingsTestKit";

// Intent: INA-451, a Secrets use asked from a computer that runs work "starts
// its program whenever the captain approves it, or the card says it can no
// longer start". The card closes as allowed at the press; a computer that then
// never collected the secret left the use to end unsent, and only its
// crewmate heard.
const words = SECRET_APPROVAL_CARD_WORDS;
const notes = (f: Fixture) => f.cards.filter(({ id }) => id.startsWith(SECRET_NOT_STARTED_CARD));
const macrotask = () => new Promise<void>((done) => setImmediate(done));

async function askedThere(options: Parameters<typeof commandElsewhere>[2]) {
  const f = fixture();
  await f.put("release-key");
  const w = await scriptFolder();
  const there = commandElsewhere(f, "task-a", options);
  const ask = (id: string) =>
    there.inject({
      id,
      reason: `Upload ${id}`,
      cwd: w.cwd,
      argv: ["/bin/sh", w.script, `--${id}`],
      env: { KEY: "release-key" },
    });
  return { f, w, ask };
}

/**
 * Lets the 300 seconds a started use waits for its computer pass; `before`
 * runs just short of them. `waits` counts the timers that have to be set
 * first: that limit's, and a waiting take's own.
 */
async function collectsNothing(start: () => Promise<unknown>, before = () => {}, waits = 1) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const started = start();
  while (vi.getTimerCount() < waits) await macrotask();
  vi.advanceTimersByTime(299_999);
  await macrotask();
  before();
  vi.advanceTimersByTime(1);
  await started;
  vi.useRealTimers();
}

afterEach(() => vi.useRealTimers());

describe("an allowed use on a computer that runs work whose program never began", () => {
  it("says on a note that it can no longer start once its computer collected nothing for 300 seconds", async () => {
    const { f, w, ask } = await askedThere({ reachable: false });
    const asked = await ask("a");
    const card = f.up()[0];
    await collectsNothing(
      () => f.click(SECRETS_WORDS.once, card),
      () => expect(notes(f)).toEqual([]),
    );

    await vi.waitFor(() => expect(notes(f)).toHaveLength(1));
    const [note] = notes(f);
    expect(note).toMatchObject({
      id: `${SECRET_NOT_STARTED_CARD}${asked.request}`,
      title: words.notStartedTitle,
      taskId: "task-a",
      actions: [],
    });
    expect(note?.body).toContain(
      `${words.notStartedBody("Build Mac")} ${words.notStartedAskAgain}`,
    );
    expect(note?.body).toContain("release-key");
    expect(note?.body).toContain("Upload a");
    expect(f.heard).toEqual([{ task: "task-a", state: "unavailable" }]);
    expect(await w.ran()).toEqual([]);
  });

  it("says so when that computer went out of reach while its call for the values waited here", async () => {
    let inReach = true;
    const { f, w, ask } = await askedThere({ reachable: true, inReach: () => inReach });
    const asked = await ask("a");
    inReach = false;
    await collectsNothing(
      () => f.click(SECRETS_WORDS.once, f.up()[0]),
      () => expect(notes(f)).toEqual([]),
      2,
    );
    await vi.waitFor(() =>
      expect(notes(f).map(({ id }) => id)).toEqual([`${SECRET_NOT_STARTED_CARD}${asked.request}`]),
    );
    expect(await f.state(asked.request)).toBe("unavailable");
    expect(await w.ran()).toEqual([]);
  });

  it("starts the program when that computer is back within the 300 seconds and asks again", async () => {
    let inReach = true;
    const { f, w, ask } = await askedThere({ reachable: true, inReach: () => inReach });
    const take = vi.spyOn(f.settings, "take");
    const asked = await ask("a");
    await vi.waitFor(() => expect(take).toHaveBeenCalledTimes(1));
    const [context, request, call] = take.mock.calls[0] ?? [];
    if (!context || !request || !call) throw new Error("No take waits.");
    inReach = false;
    const allowed = f.click(SECRETS_WORDS.once, f.up()[0]);
    await vi.waitFor(async () => expect(await f.state(asked.request)).toBe("executing"));
    for (let i = 0; i < 20; i += 1) await macrotask();
    expect(await w.ran()).toEqual([]);

    // The link asks its cut-off call again under the same id; the first one here hears the end only.
    inReach = true;
    const again = await f.settings.take(context, request, call, () => inReach);
    expect(again).toHaveProperty("values");
    f.settings.elsewhere(context, { op: "ended", request, result: { exitCode: 0 } });
    await allowed;
    expect(await f.state(asked.request)).toBe("completed");
    expect(notes(f)).toEqual([]);
  });

  it("says so after a device's signed Allow too", async () => {
    const { f, ask } = await askedThere({ reachable: false });
    const key = await enrolled(f);
    const asked = await ask("a");
    const signed = await signRows(f, key, [asked.request]);
    const card = f.up().find(({ id }) => id.startsWith("card-secrets-use-"))?.id ?? "";
    await collectsNothing(() => f.settings.decideRemotely(signed.input(card, [])));
    await vi.waitFor(() =>
      expect(notes(f).map(({ id }) => id)).toEqual([`${SECRET_NOT_STARTED_CARD}${asked.request}`]),
    );
  });

  it("says something changed when the secret was replaced before the press was confirmed", async () => {
    const { f, w, ask } = await askedThere({ reachable: true });
    const asked = await ask("a");
    const card = f.up()[0];
    const entry = (await f.settings.view()).entries[0];
    await f.settings.put({
      ref: "release-key",
      label: "release-key",
      value: "invented-replacement",
      expectedVersion: entry?.version ?? 0,
      expectedRevision: entry?.revision ?? null,
      environment: "",
    });
    await f.click(SECRETS_WORDS.once, card);
    expect(await f.state(asked.request)).toBe("invalidated");
    await vi.waitFor(() => expect(notes(f)).toHaveLength(1));
    expect(notes(f)[0]?.body).toContain(words.changed);
    expect(f.confirms()).toBe(0);
    expect(await w.ran()).toEqual([]);
  });

  it("puts up no note for a run a saved decision started, since no card closed for it", async () => {
    const { f, w, ask } = await askedThere({ reachable: true });
    const first = await ask("a");
    await f.click(SECRETS_WORDS.always, f.up()[0]);
    await f.ended(first.request);
    await collectsNothing(() =>
      commandElsewhere(f, "task-a", { reachable: false }).inject({
        id: "again",
        reason: "Upload again",
        cwd: w.cwd,
        argv: ["/bin/sh", w.script, "--a"],
        env: { KEY: "release-key" },
      }),
    );
    await vi.waitFor(() =>
      expect(f.heard.at(-1)).toEqual({ task: "task-a", state: "unavailable" }),
    );
    await f.settings.view();
    expect(notes(f)).toEqual([]);
  });
});
