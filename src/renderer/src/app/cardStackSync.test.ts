import { cardStackVersion } from "@shared/cardStackVersion";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syncCardStack } from "./cardStackSync";
import { useShellStore } from "./store";
import { card, resetShell } from "./storeTestKit";

afterEach(() => {
  vi.unstubAllGlobals();
  resetShell();
});

describe("card stack sync (SCR-379)", () => {
  it("reports the window's stack and applies the home's missed snapshot", async () => {
    const old = card({ id: "launch", status: "ready", body: "Review the launch." });
    const current = { ...old, body: "Review the launch on Friday." };
    useShellStore.getState().applyCards([old]);
    useShellStore.setState({ cardsSnapshotLoaded: true });
    const sync = vi.fn(async () => ({ stale: true, version: "a".repeat(64) }));
    const list = vi.fn(async () => [current]);
    vi.stubGlobal("window", {
      infinitary: {
        app: { healthcheck: async () => ({ changes: ["card-stack-sync"] }) },
        cards: { sync, list },
      },
    });
    await syncCardStack(useShellStore.getState);
    expect(sync).toHaveBeenCalledWith(await cardStackVersion([old]));
    expect(useShellStore.getState().ownedCards[0]?.body).toBe("Review the launch on Friday.");
  });

  it("does not reread a current stack", async () => {
    useShellStore
      .getState()
      .applyCards([card({ id: "launch", status: "ready", body: "Review the launch." })]);
    useShellStore.setState({ cardsSnapshotLoaded: true });
    const list = vi.fn();
    vi.stubGlobal("window", {
      infinitary: {
        app: { healthcheck: async () => ({ changes: ["card-stack-sync"] }) },
        cards: { sync: async () => ({ stale: false, version: "b".repeat(64) }), list },
      },
    });
    await syncCardStack(useShellStore.getState);
    expect(list).not.toHaveBeenCalled();
  });

  it("remembers the home's version when this window cannot read a newer card field (SCR-379)", async () => {
    const visible = card({
      id: "firstmate-failure",
      status: "ready",
      body: "The first mate stopped.",
      actions: [
        { id: "retry-firstmate", label: "Retry", effect: { kind: "host", op: "retry-firstmate" } },
      ],
    });
    useShellStore.getState().applyCards([visible]);
    useShellStore.setState({ cardsSnapshotLoaded: true });
    const newerHomeCards = [
      {
        ...visible,
        actions: visible.actions.map((action) => ({ ...action, firstmateGuarded: true })),
      },
    ];
    const homeVersion = await cardStackVersion(newerHomeCards);
    const sync = vi.fn(async (version: string) => ({
      stale: version !== homeVersion,
      version: homeVersion,
    }));
    const list = vi.fn(async () => [visible]);
    vi.stubGlobal("window", {
      infinitary: {
        app: { healthcheck: async () => ({ changes: ["card-stack-sync"] }) },
        cards: { sync, list },
      },
    });
    await syncCardStack(useShellStore.getState);
    await syncCardStack(useShellStore.getState);
    expect(list).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenLastCalledWith(homeVersion);
  });

  it("does not replace a newer push with an older sync answer", async () => {
    const old = card({ id: "launch", status: "ready", body: "Review the launch." });
    const newer = { ...old, body: "Review the launch on Monday." };
    const stale = { ...old, body: "Review the launch on Friday." };
    useShellStore.getState().applyCards([old]);
    useShellStore.setState({ cardsSnapshotLoaded: true });
    let answer: (value: (typeof stale)[]) => void = () => {};
    const pending = new Promise<(typeof stale)[]>((resolve) => {
      answer = resolve;
    });
    const sync = vi.fn(async () => ({ stale: true, version: "c".repeat(64) }));
    const list = vi.fn(() => pending);
    vi.stubGlobal("window", {
      infinitary: {
        app: { healthcheck: async () => ({ changes: ["card-stack-sync"] }) },
        cards: { sync, list },
      },
    });
    const checking = syncCardStack(useShellStore.getState);
    await vi.waitFor(() => expect(list).toHaveBeenCalled());
    useShellStore.getState().applyCards([newer]);
    answer([stale]);
    await checking;
    expect(useShellStore.getState().ownedCards[0]?.body).toBe("Review the launch on Monday.");
  });
});
