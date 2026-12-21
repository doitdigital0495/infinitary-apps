/**
 * A panel's cards on the window's stack, apart from stackActions.test.ts: no
 * test here focuses a project, so its projectFocus mock is not carried over.
 */
import { PANEL_OPEN_CARDS_MAX } from "@shared/plugins/panelCards";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isHeldEntry, panelCardEntryId, shownCard, stackOf } from "./stack";
import { useShellStore } from "./store";
import { card, DECIDE, resetShell } from "./storeTestKit";

describe("a panel's cards on the card stack (docs/ui-plugins.md, \"A panel's cards\")", () => {
  const shell = () => useShellStore.getState();
  const shown = () => shownCard(shell().cards, shell().cardIndex, [], shell().records);
  const reader = { view: "reader", title: "Reading", data: { at: 1 } };
  beforeEach(() =>
    useShellStore.setState({
      cards: [],
      records: [],
      cardIndex: 0,
      recording: false,
      firstmateBusy: false,
      unreadCardIds: [],
      cardsSeeded: true,
    }),
  );
  afterEach(resetShell);

  it("puts a card up at the front from the captain's click or key, a held entry as wide as asked", () => {
    shell().applyCards([card({ id: "decision", status: "ready", actions: DECIDE })]);
    const id = shell().emitPanelCard("reading-list", { ...reader, width: "regular" }, true);
    expect(id).toBe("card-1");
    expect(shown()).toMatchObject({
      id: panelCardEntryId("reading-list", "card-1"),
      width: "regular",
      panelCard: { panel: "reading-list", id: "card-1", view: "reader", data: { at: 1 } },
    });
    expect(isHeldEntry(shown())).toBe(true);
    expect(shell().unreadCardIds).toEqual([]);
  });

  it("puts one raised on its own behind the card being read, marked new", () => {
    shell().applyCards([card({ id: "decision", status: "ready", actions: DECIDE })]);
    const id = shell().emitPanelCard("reading-list", { ...reader, id: "later" }, false);
    expect(shown()?.id).toBe("decision");
    expect(shell().unreadCardIds).toEqual([panelCardEntryId("reading-list", id)]);
    shell().prevCard();
    expect(shown()?.id).toBe(panelCardEntryId("reading-list", "later"));
    expect(shell().unreadCardIds).toEqual([]);
  });

  it("shows one raised on its own at once when nothing else is up", () => {
    shell().emitPanelCard("reading-list", reader, false);
    expect(shown()?.panelCard?.id).toBe("card-1");
    expect(shell().unreadCardIds).toEqual([]);
    expect(stackOf(shell()).length).toBeGreaterThan(0);
  });

  it("revises an open card in place, and brings it forward only from a click or key", () => {
    shell().applyCards([card({ id: "decision", status: "ready", actions: DECIDE })]);
    shell().emitPanelCard("reading-list", { ...reader, id: "r" }, false);
    shell().emitPanelCard(
      "reading-list",
      { ...reader, id: "r", title: "Read later", data: 2 },
      false,
    );
    expect(shell().records).toEqual([
      {
        panelCard: {
          panel: "reading-list",
          id: "r",
          view: "reader",
          title: "Read later",
          width: "wide",
          height: "content",
          data: 2,
          // Put up twice: its view hears each time, its data new or not.
          revision: 2,
          kept: null,
          aim: null,
        },
      },
    ]);
    expect(shown()?.id).toBe("decision");
    shell().emitPanelCard("reading-list", { ...reader, id: "r", data: 3 }, true);
    expect(shown()?.panelCard).toMatchObject({ id: "r", data: 3 });
    expect(shell().records).toHaveLength(1);
  });

  it("points the turn at the task its card aims at while shown - the task board's selected tile", async () => {
    const send = vi.fn(async () => ({ ok: true as const }));
    vi.stubGlobal("window", { infinitary: { conversation: { send } } });
    useShellStore.setState({
      cards: [card({ id: "card-fm-1", status: "ready", title: "Quota", body: "ok" })],
    });
    shell().emitPanelCard("now", { id: "board", view: "board", title: "Task board" }, true);
    shell().setInputText("what about this one?");
    shell().submit();
    await Promise.resolve();
    expect(send).toHaveBeenLastCalledWith("what about this one?");
    shell().aimPanelCard("now", "board", "t2");
    shell().setInputText("and this one?");
    shell().submit();
    await Promise.resolve();
    expect(send).toHaveBeenLastCalledWith({
      text: "and this one?",
      images: undefined,
      visibleCardId: undefined,
      taskId: "t2",
      pastCardId: undefined,
    });
    shell().nextCard();
    shell().setInputText("and the card?");
    shell().submit();
    expect(send).toHaveBeenLastCalledWith({
      text: "and the card?",
      images: undefined,
      visibleCardId: "card-fm-1",
      taskId: undefined,
      pastCardId: undefined,
    });
    vi.unstubAllGlobals();
    useShellStore.setState({ inputText: "" });
  });

  it("keeps a card's place on its entry through a revision, until Hide lets it go", () => {
    shell().emitPanelCard("reading-list", { ...reader, id: "r" }, true);
    shell().keepPanelCard("reading-list", "r", { scroll: 120 });
    expect(shown()?.panelCard?.kept).toEqual({ scroll: 120 });
    shell().emitPanelCard("reading-list", { ...reader, id: "r", data: 2 }, false);
    expect(shown()?.panelCard).toMatchObject({ data: 2, kept: { scroll: 120 } });
    shell().keepPanelCard("reading-list", "gone", 1);
    expect(shell().records).toHaveLength(1);
    shell().closeRecord();
    shell().emitPanelCard("reading-list", { ...reader, id: "r" }, true);
    expect(shown()?.panelCard?.kept).toBeNull();
  });

  it("keeps any number of a panel's cards up to its bound, then says why", () => {
    for (let n = 0; n < PANEL_OPEN_CARDS_MAX; n++) {
      shell().emitPanelCard("reading-list", { ...reader, id: `c${n}` }, false);
    }
    expect(() => shell().emitPanelCard("reading-list", reader, false)).toThrow(
      `${PANEL_OPEN_CARDS_MAX} cards open; close one with cards.close first`,
    );
    // A revision is not a new card, and another panel has its own bound.
    expect(shell().emitPanelCard("reading-list", { ...reader, id: "c0" }, false)).toBe("c0");
    expect(shell().emitPanelCard("notes", reader, false)).toBe("card-1");
    // The refusal names the panel API that really frees its slot.
    shell().closePanelCard("reading-list", "c0");
    expect(shell().emitPanelCard("reading-list", { ...reader, id: "replacement" }, false)).toBe(
      "replacement",
    );
  });

  it("hides the shown card on Hide, and takes a panel's cards off with the panel", () => {
    shell().emitPanelCard("reading-list", { ...reader, id: "a" }, true);
    shell().emitPanelCard("reading-list", { ...reader, id: "b" }, false);
    shell().emitPanelCard("notes", { ...reader, id: "n" }, false);
    shell().closeRecord();
    expect(shell().records.map((held) => ("panelCard" in held ? held.panelCard.id : null))).toEqual(
      ["n", "b"],
    );
    shell().closePanelCards("reading-list");
    expect(shell().records.map((held) => ("panelCard" in held ? held.panelCard.id : null))).toEqual(
      ["n"],
    );
    expect(shell().unreadCardIds).not.toContain(panelCardEntryId("reading-list", "b"));
    shell().closePanelCard("notes", "n");
    expect(shell().records).toEqual([]);
    expect(stackOf(shell())).toHaveLength(0);
  });
});
