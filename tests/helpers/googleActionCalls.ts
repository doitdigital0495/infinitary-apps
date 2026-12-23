import { NOTICE_ACCEPTED } from "@shared/integrations";
import { fencedSpans } from "@shared/outsideData";
import { expect } from "vitest";
import { type GoogleWorld, googleWorld, probeArrived } from "./googleWorld";

/**
 * Calls of the Google row's actions as a crewmate makes them, at the rules a
 * new sign-in starts with (docs/integrations.md, "Google"): a read or a
 * change goes straight to Google, a send waits for the captain's card, and
 * an action that starts off runs only once Settings turned it on.
 */

/** Signed in with every box ticked and the sign-in's own probe answered. */
export async function signedInGoogle(
  cleanup: (() => void | Promise<void>)[],
): Promise<GoogleWorld> {
  const world = await googleWorld(cleanup);
  await world.integrations.signIn("google", NOTICE_ACCEPTED);
  await probeArrived(world);
  return world;
}

export const call = (world: GoogleWorld, action: string, input: unknown) =>
  world.integrations
    .forTask("task-1")
    .call("Google", action, input, undefined, "For the October shoot.");

const asksOf = (world: GoogleWorld) => world.tasks.get("task-1")?.delivery?.writeAsks ?? [];

/** An answer's JSON, read from the one span Google's words are fenced in. */
export function parsed(text: string): Record<string, unknown> {
  const [span] = fencedSpans(text);
  if (!span) throw new Error(`Not fenced as data from outside: ${text.slice(0, 200)}`);
  return JSON.parse(span.words) as Record<string, unknown>;
}

/** A read or a change: it reaches Google at once, with no card of the app's. */
export async function ran(world: GoogleWorld, action: string, input: unknown) {
  const asks = asksOf(world).length;
  const answer = await call(world, action, input);
  expect(answer.refused, answer.text).toBeUndefined();
  expect(asksOf(world)).toHaveLength(asks);
  return parsed(answer.text);
}

/** A send: nothing reaches Google until the captain answers its card with Send. */
export async function sentAfterCard(world: GoogleWorld, action: string, input: unknown) {
  const before = world.google.seen.length;
  expect((await call(world, action, input)).refused).toBe("refused");
  expect(world.google.seen).toHaveLength(before);
  const ask = asksOf(world).at(0);
  expect(ask).toMatchObject({ kind: "integration", action });
  const sent = await world.integrations.sendAsk("task-1", ask?.id ?? "");
  expect(sent.outcome).toEqual({ kind: "ran" });
  return parsed(sent.answer ?? "");
}

/** An action that starts off: refused with nothing sent, then run once Settings turned it on. */
export async function ranOnceTurnedOn(world: GoogleWorld, action: string, input: unknown) {
  const before = world.google.seen.length;
  const asks = asksOf(world).length;
  expect(await call(world, action, input)).toMatchObject({
    refused: "refused",
    text: expect.stringContaining(`${action} is off`),
  });
  expect(asksOf(world)).toHaveLength(asks);
  expect(world.google.seen).toHaveLength(before);
  world.integrations.configure("google", { actions: { [action]: true } });
  return ran(world, action, input);
}

/** The last tool call Google received, by its own tool's name and arguments. */
export const lastCall = (world: GoogleWorld) => {
  const last = world.google.calls().at(-1);
  return last && { tool: last.tool, args: last.args };
};
