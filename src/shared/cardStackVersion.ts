import { type Card, cardsSnapshotSchema } from "./cards";

/** A digest of the snapshot normalized by this build's card contract. */
export async function cardStackVersion(cards: Card[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(cardsSnapshotSchema.parse(cards)));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
