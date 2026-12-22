import type {
  IntegrationActionSpec,
  IntegrationAnswer,
  IntegrationConnection,
  IntegrationSplit,
} from "./binding";
import { signatureHolds } from "./yeses";

/**
 * A broad action a kind split into smaller ones (`IntegrationSplit`,
 * docs/integrations.md, "Splitting an action"): which new action an old call
 * is, and what the person chose for the old name says about the new ones.
 *
 * An old name stays in the off list and the Asks you list beside the new
 * ones, so an older build opened later still finds the action off, until the
 * person takes one of its new actions off that list. Where a new action took
 * the old one's own name, the name alone cannot tell the two apart, so
 * `split-settled.json` says which of them were changed since; without that
 * file the old choice stands, which refuses or asks more, never less.
 */
type Splitting = Pick<IntegrationConnection, "actions" | "splits">;

/** Which choice a split's name stands in: the off list, or the Asks you list of a place that asks itself. */
export type SplitChoice = "off" | "asks";

const specNamed = (connection: Splitting, name: string) =>
  connection.actions.find((spec) => spec.name === name);

export const splitNamed = (connection: Splitting, name: string): IntegrationSplit | undefined =>
  connection.splits?.find((split) => split.name === name);

/** The names a saved list holds now: its own, and every action a listed old name covered. */
export function carriedNames(
  names: readonly string[],
  connection: Splitting,
  settled: readonly string[] = [],
): string[] {
  const listed = new Set(names);
  const carried = new Set(names);
  for (const split of connection.splits ?? [])
    if (listed.has(split.name) && !settled.includes(split.name))
      for (const name of split.covers) carried.add(name);
  return [...carried].sort();
}

/**
 * A list after the person changed `touched`, `names` being what
 * `carriedNames` answered with that change made: an old name goes once one
 * of its actions left the list, and one that a new action shares is settled.
 */
export function settledNames(
  names: readonly string[],
  connection: Splitting,
  touched: readonly string[],
): { names: string[]; settled: string[] } {
  const left = new Set(names);
  const settled: string[] = [];
  for (const split of connection.splits ?? []) {
    if (specNamed(connection, split.name)) {
      if (touched.some((name) => name === split.name || split.covers.includes(name)))
        settled.push(split.name);
    } else if (touched.some((name) => split.covers.includes(name) && !left.has(name)))
      left.delete(split.name);
  }
  return { names: [...left].sort(), settled };
}

/**
 * The reads an Always allowed on an old broad read now stands for, by the
 * signature kept for the old name; none for a change or a send, which start
 * asking, nor for an action that starts off. A signature the new action of
 * that name holds too is that action's own yes, not the old one's.
 */
export function carriedReads(
  connection: Splitting,
  approvals: Readonly<Record<string, string>>,
): IntegrationActionSpec[] {
  return (connection.splits ?? []).flatMap((split) => {
    const kept = approvals[split.name];
    if (kept === undefined || split.was.effect !== "reads") return [];
    const now = specNamed(connection, split.name);
    if (now && signatureHolds(now, kept)) return [];
    const { descriptions, ...was } = split.was;
    if (!descriptions.some((description) => signatureHolds({ ...was, description }, kept)))
      return [];
    return split.covers.flatMap((name) => {
      const spec = specNamed(connection, name);
      return spec?.effect === "reads" && !spec.startsOff ? [spec] : [];
    });
  });
}

/**
 * The one action a call reaches: the action of that name, or the one an old
 * broad name's input means. An action that shares an old name takes every
 * input that fits it, and an old input that does not is resolved as before.
 * Every rule is then the reached action's own, so an old name never runs an
 * action that is off.
 */
export function reachedAction(
  connection: Splitting,
  place: string,
  name: string,
  input: unknown,
): { spec: IntegrationActionSpec; input: unknown } | IntegrationAnswer {
  const spec = specNamed(connection, name);
  const split = splitNamed(connection, name);
  if (spec && (!split || spec.input.safeParse(input ?? {}).success)) return { spec, input };
  if (!split)
    return {
      // i18n-exempt: words served to the crew, which stay English
      text: `${place} has no action "${name}". Its actions: ${connection.actions.map((entry) => entry.name).join(", ")}.`,
      refused: "invalid",
    };
  const reached = split.resolve(input ?? {});
  if (!("refused" in reached) && split.covers.includes(reached.action)) {
    const target = specNamed(connection, reached.action);
    if (target) return { spec: target, input: reached.input };
  }
  if (spec) return { spec, input };
  return {
    // i18n-exempt: words served to the crew, which stay English
    text: `${splitWords(place, split)} ${
      "refused" in reached
        ? reached.refused
        : `This call is ${reached.action}, which ${place} does not offer now.`
    }`,
    refused: "invalid",
  };
}

/** What a caller of an old name reads: the smaller actions that replaced it. */
export function splitWords(place: string, split: IntegrationSplit): string {
  // i18n-exempt: words served to the crew, which stay English
  return `${place}'s action ${split.name} was split into smaller ones: ${split.covers.join(", ")}.`;
}

/**
 * The actions a panel's manifest names, each old broad name standing for
 * every action it covered, so a panel written before the split keeps its
 * reach and gains none.
 */
export function namedActions(connection: Splitting, names: readonly string[]): Set<string> {
  return new Set(names.flatMap((name) => [name, ...(splitNamed(connection, name)?.covers ?? [])]));
}
