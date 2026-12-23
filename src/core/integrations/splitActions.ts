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
 * person takes one of its new actions off that list.
 *
 * A name a narrower action keeps (`IntegrationSplit.keeps`) may stand in a
 * list for either action, so a list saved since the split says so with one
 * more entry beside it (`sinceSplit`), which an older build ignores.
 */
type Splitting = Pick<IntegrationConnection, "actions" | "splits">;

/** The entry that says a list's `name` is the narrower action alone. */
const sinceSplit = (name: string) => `${name}_alone`;

const specNamed = (connection: Splitting, name: string) =>
  connection.actions.find((spec) => spec.name === name);

export const splitNamed = (connection: Splitting, name: string): IntegrationSplit | undefined =>
  connection.splits?.find((split) => split.name === name);

/**
 * Refuse a kind whose new action keeps the broad one's name without saying
 * so: a saved choice under that name could then mean either, so an Off could
 * stop holding.
 */
export function checkSplits(connection: Splitting): void {
  for (const split of connection.splits ?? []) {
    const kept = specNamed(connection, split.name) !== undefined;
    if (kept !== (split.keeps === true))
      throw new Error(
        kept
          ? `${split.name} was split, so no action may keep that name`
          : `${split.name} says it keeps its name, but no action has it`,
      );
    if (split.keeps && specNamed(connection, sinceSplit(split.name)))
      throw new Error(`${sinceSplit(split.name)} marks a saved list, so no action may have it`);
  }
}

/** The names a saved list holds now: its own, and every action a listed old name covered. */
export function carriedNames(names: readonly string[], connection: Splitting): string[] {
  const listed = new Set(names);
  const carried = new Set(names);
  for (const split of connection.splits ?? [])
    if (listed.has(split.name) && !(split.keeps && listed.has(sinceSplit(split.name))))
      for (const name of split.covers) carried.add(name);
  return [...carried].sort();
}

/**
 * A list `carriedNames` answered, after the person changed it: an old name
 * goes once one of its actions left the list, and one a narrower action keeps
 * stands from now on for that action alone.
 */
export function keptNames(names: readonly string[], connection: Splitting): string[] {
  const left = new Set(names);
  for (const split of connection.splits ?? [])
    if (split.keeps) {
      if (left.has(split.name)) left.add(sinceSplit(split.name));
      else left.delete(sinceSplit(split.name));
    } else if (split.covers.some((name) => !left.has(name))) left.delete(split.name);
  return [...left].sort();
}

/**
 * The reads an Always allowed on an old broad read now stands for, by the
 * signature kept for the old name; none for a change or a send, which start
 * asking, nor for an action that starts off.
 */
export function carriedReads(
  connection: Splitting,
  approvals: Readonly<Record<string, string>>,
): IntegrationActionSpec[] {
  return (connection.splits ?? []).flatMap((split) => {
    const kept = approvals[split.name];
    if (kept === undefined || split.was.effect !== "reads") return [];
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
 * The names an administrator may have denied this action under: its own and
 * every broad action it was split from.
 */
export function namesOf(connection: Pick<Splitting, "splits">, name: string): string[] {
  return [
    name,
    ...(connection.splits ?? [])
      .filter((split) => split.covers.includes(name))
      .map((split) => split.name),
  ];
}

/**
 * The one action a call reaches: the action of that name, or the one an old
 * broad name's input means. Every rule is then the reached action's own, so
 * an old name never runs an action that is off.
 */
export function reachedAction(
  connection: Splitting,
  place: string,
  name: string,
  input: unknown,
): { spec: IntegrationActionSpec; input: unknown } | IntegrationAnswer {
  const spec = specNamed(connection, name);
  const split = splitNamed(connection, name);
  if (spec && !split) return { spec, input };
  if (!split)
    return {
      // i18n-exempt: words served to the crew, which stay English
      text: `${place} has no action "${name}". Its actions: ${connection.actions.map((entry) => entry.name).join(", ")}.`,
      refused: "invalid",
    };
  const reached = split.resolve(input ?? {});
  if (
    !("refused" in reached) &&
    (split.covers.includes(reached.action) || (split.keeps && reached.action === name))
  ) {
    const target = specNamed(connection, reached.action);
    if (target) return { spec: target, input: reached.input };
  }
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
 * reach and gains none. A name a narrower action keeps stands for that action
 * alone: a manifest written since the split means only that.
 */
export function namedActions(connection: Splitting, names: readonly string[]): Set<string> {
  return new Set(
    names.flatMap((name) => {
      const split = splitNamed(connection, name);
      return [name, ...(split && !split.keeps ? split.covers : [])];
    }),
  );
}
