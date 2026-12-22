import type {
  IntegrationActionSpec,
  IntegrationAnswer,
  IntegrationBinding,
  IntegrationConnection,
} from "./binding";
import { carriedNames, settledNames } from "./splitActions";
import type { IntegrationSettingsStore } from "./store";

/**
 * A place that asks the person itself (`IntegrationBinding.asksItself`,
 * docs/integrations.md "The rules"): its actions whose effect it names start
 * at Always allowed, drawn as that place asking, until the person sets one
 * to Asks you, which `chosen-asks.json` keeps so a restart or a later build
 * does not undo it. `IntegrationsService` is the one writer.
 */
type PlaceRow = {
  ref: string;
  binding: Pick<IntegrationBinding, "asksItself">;
  connection: Pick<IntegrationConnection, "actions" | "splits">;
};

/** The row's Asks you list, an old broad name standing for the actions it was split into. */
const chosenHere = (
  store: IntegrationSettingsStore,
  row: PlaceRow,
  names: readonly string[] = [],
): string[] =>
  row.connection.splits
    ? carriedNames(names, row.connection, store.splitSettled()[row.ref]?.asks)
    : [...names];

/**
 * The action starts at Always allowed with the place asking instead, and
 * the person has not set it to Asks you; an unreadable record of those
 * choices leaves it asking.
 */
export function placeAsks(
  store: IntegrationSettingsStore,
  row: PlaceRow,
  spec: IntegrationActionSpec,
): boolean {
  if (!row.binding.asksItself?.effects.includes(spec.effect)) return false;
  const chosen = store.chosenAsks();
  return chosen !== undefined && !chosenHere(store, row, chosen[row.ref]).includes(spec.name);
}

/** Keep or drop the person's own Asks you on actions that would start at the place asking. */
export function chooseAsks(
  store: IntegrationSettingsStore,
  row: PlaceRow,
  specs: readonly IntegrationActionSpec[],
  asks: boolean,
): void {
  const effects = row.binding.asksItself?.effects;
  const chosen = specs.filter((spec) => effects?.includes(spec.effect)).map((spec) => spec.name);
  if (!effects || chosen.length === 0) return;
  const read = store.chosenAsks();
  const all = read ?? {};
  // An unreadable record asks before every such action, so rewriting it keeps them all asking.
  const names = new Set(
    read
      ? chosenHere(store, row, all[row.ref])
      : row.connection.actions
          .filter((action) => effects.includes(action.effect))
          .map((action) => action.name),
  );
  if (read && chosen.every((name) => names.has(name) === asks)) return;
  for (const name of chosen)
    if (asks) names.add(name);
    else names.delete(name);
  const next = settledNames([...names], row.connection, chosen);
  if (next.names.length > 0) all[row.ref] = next.names;
  else delete all[row.ref];
  store.writeChosenAsks(all);
  store.settleSplits(row.ref, "asks", next.settled);
}

/**
 * A call to a place that asks itself carries the agent's reason whatever
 * its rule, since the place's own question is the card that shows it; a
 * panel's reason is its manifest's, so it is never refused here.
 */
export function reasonRefusal(
  row: PlaceRow,
  name: string,
  action: string,
  caller: "task" | "firstmate" | "reader" | "panel",
  reason: string | undefined,
): IntegrationAnswer | undefined {
  if (!row.binding.asksItself || caller === "panel") return undefined;
  if (typeof reason === "string" && reason.trim()) return undefined;
  return {
    // i18n-exempt: words served to the crew, which stay English
    text: `Not run: ${name} may ask the captain about ${action} itself, and its question shows your reason. Call again with ${caller === "task" ? "--reason" : "reason"} explaining why this action is needed.`,
    refused: "invalid",
  };
}

/** What a connection whose place asks itself tells the crew beside its actions. */
export function placeAsksWords(place: string): string {
  // i18n-exempt: words served to the crew, which stay English
  return `${place} asks the captain itself before reading or changing what others own or see. An action at allow has no card of the app's, yet ${place}'s own question may still hold a call for the captain's click. Every call here needs a reason, which that question shows.`;
}
