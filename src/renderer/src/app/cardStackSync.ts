import { cardStackVersion } from "@shared/cardStackVersion";
import type { ShellGet } from "./store";

const CARD_SYNC_MS = 10_000;

/** A delayed reply cannot replace a newer snapshot already drawn in this window. */
export async function syncCardStack(get: ShellGet): Promise<void> {
  const sync = window.infinitary.cards.sync;
  if (!sync || !get().cardsSnapshotLoaded) return;
  const home = await window.infinitary.app.healthcheck();
  if (!home.changes?.includes("card-stack-sync")) return;
  const snapshot = get().ownedCards;
  const version = await cardStackVersion(snapshot);
  if (get().ownedCards !== snapshot) return;
  const answer = await sync(version);
  if (!answer.stale || get().ownedCards !== snapshot) return;
  const cards = await window.infinitary.cards.list();
  if (get().ownedCards === snapshot) get().applyCards(cards);
}

export function startCardStackSync(get: ShellGet): void {
  let checking = false;
  const timer = window.setInterval(() => {
    if (checking) return;
    checking = true;
    void syncCardStack(get)
      .catch((error: unknown) => console.warn("Card stack sync failed", error))
      .finally(() => {
        checking = false;
      });
  }, CARD_SYNC_MS);
  window.addEventListener("pagehide", () => window.clearInterval(timer), { once: true });
}
