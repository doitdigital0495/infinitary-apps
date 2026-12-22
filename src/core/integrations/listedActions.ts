import { integrationActionGroup, integrationGroups } from "@shared/integrations";
import type { IntegrationActionSpec, IntegrationAnswer } from "./binding";
import { DENIED_TOOL_WORDS } from "./heldWords";
import type { TaskIntegrations } from "./serviceTypes";

/**
 * How the crew, the first mate and a panel read a connection's actions
 * (docs/integrations.md, "What a crewmate is told"): counts per group in the
 * bare list, then names, then one action whole, so a connection with a
 * hundred actions costs a line per group until someone needs one of them.
 */
export type ActionLens = {
  /** Only these actions, for a panel whose manifest names them. */
  only?: ReadonlySet<string>;
  /** The rule as it holds for this caller. */
  rule: (spec: IntegrationActionSpec) => string;
  /** Every rule `rule` may answer, so each group's counts carry the same columns. */
  rules: readonly string[];
  denied: (spec: IntegrationActionSpec) => boolean;
};

const seen = (specs: readonly IntegrationActionSpec[], lens: ActionLens) =>
  lens.only ? specs.filter((spec) => lens.only?.has(spec.name)) : specs;

/** Each group with how many of its actions stand at each rule. */
export function countedGroups(specs: readonly IntegrationActionSpec[], lens: ActionLens) {
  return integrationGroups(seen(specs, lens)).map(({ id, actions }) => {
    const at = actions.map(lens.rule);
    const denied = actions.filter(lens.denied).length;
    return {
      group: id,
      actions: actions.length,
      ...Object.fromEntries(
        lens.rules.map((rule) => [rule, at.filter((one) => one === rule).length]),
      ),
      ...(denied > 0 ? { denied } : {}),
    };
  });
}

const facts = (spec: IntegrationActionSpec, lens: ActionLens) => ({
  name: spec.name,
  group: integrationActionGroup(spec).id,
  effect: spec.effect,
  rule: lens.rule(spec),
  ...(lens.denied(spec) ? { denied: DENIED_TOOL_WORDS } : {}),
});

/** Every action's name, group, effect and rule, without what it does or takes. */
export const namedOnly = (specs: readonly IntegrationActionSpec[], lens: ActionLens) =>
  seen(specs, lens).map((spec) => facts(spec, lens));

/** One action whole: what it does and its input's JSON Schema beside those facts. */
export const shownWhole = (spec: IntegrationActionSpec, lens: ActionLens) => ({
  ...facts(spec, lens),
  description: spec.offers ? `${spec.description} ${spec.offers}` : spec.description,
  // The input side, so a field with a default is not one a caller must give.
  input: spec.schema ?? spec.input.toJSONSchema({ io: "input" }),
});

/**
 * `show` for a computer that cannot ask for one action
 * (`integration-action-groups.md`): every action whole in one answer, which
 * is all its command ever prints.
 */
export async function shownToOlder(
  reach: Pick<TaskIntegrations, "show">,
  name: string,
): Promise<Record<string, unknown> | IntegrationAnswer> {
  const shown = await reach.show(name);
  const { actions, connection } = shown as { actions?: { name: string }[]; connection?: string };
  // A refusal, or the app's own events, which have no actions.
  if (!actions?.length || connection === undefined) return shown;
  const whole: unknown[] = [];
  for (const action of actions) {
    const one = await reach.show(connection, undefined, action.name);
    whole.push("action" in one ? one.action : action);
  }
  return { ...shown, actions: whole };
}
