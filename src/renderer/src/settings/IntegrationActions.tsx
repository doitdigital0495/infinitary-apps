import * as m from "@shared/i18n/messages.generated";
import {
  INTEGRATION_EFFECT_WORDS,
  INTEGRATIONS_MCP_WORDS,
  type IntegrationActionGroup,
  type IntegrationActionView,
  type IntegrationPlacesView,
  type IntegrationRule,
  type IntegrationRulesChoice,
  type IntegrationView,
  integrationGroupChosen,
  integrationGroupRule,
  integrationGroups,
} from "@shared/integrations";
import { Fragment, useId, useState } from "react";
import { Badge, Input, Switch } from "../design";
import { integrationEventLabel } from "./automationParts";
import { FIRSTMATE_SELECT_STYLE } from "./GeneralTab";
import { ActionPlaceKept, ActionPlaces, TaskYeses } from "./IntegrationPlaces";
import { ActionRule, AskerLine, ruleWords } from "./IntegrationRule";

/** Past this many actions the groups start closed and a search field stands over them. */
const OPEN_ACTIONS_MAX = 8;

/** A group choice's value while its actions differ, which only shows and is never sent. */
const PER_ACTION = "per-action";

type ActionsProps = {
  integration: IntegrationView;
  places: IntegrationPlacesView;
  onForget: (action: string, scope: string) => void;
  onAction: (name: string, enabled: boolean) => void;
  onRule: (name: string, allowed: boolean) => void;
  /** Absent where the first mate's computer takes no rule for a group. */
  onRules?: (choice: IntegrationRulesChoice) => void;
};

/**
 * An open row's actions in their named groups (docs/integrations.md,
 * "Groups"), each group with one choice for all of it; then what it can
 * tell - an MCP server's "A resource changed" - which a rule in Automation
 * listens to.
 */
export function IntegrationActions(props: ActionsProps) {
  const { integration, places } = props;
  const [query, setQuery] = useState("");
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});
  const many = integration.actions.length > OPEN_ACTIONS_MAX;
  const words = query.trim().toLocaleLowerCase();
  const finding = many && words !== "";
  const groups = integrationGroups(integration.actions)
    .map((group) => ({
      ...group,
      shown: finding ? group.actions.filter((action) => matches(words, group, action)) : null,
    }))
    .filter((group) => group.shown?.length !== 0);
  return (
    <>
      <AskerLine integration={integration} />
      <section
        className="fm-integrations-groups"
        aria-label={m.settingsIntegrationsActionsLabel({ name: integration.name })}
        data-integration-actions={integration.id}
      >
        {many && (
          <Input
            type="search"
            aria-label={m.settingsIntegrationsActionFind()}
            placeholder={m.settingsIntegrationsActionFind()}
            autoComplete="off"
            spellCheck={false}
            data-integration-actions-find=""
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing || query === "") return;
              // The first Escape empties the field; only the next one leaves Settings.
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }}
          />
        )}
        {groups.map(({ shown, ...group }) => (
          <ActionGroup
            key={group.id}
            {...props}
            group={group}
            found={shown}
            open={toggled[group.id] ?? !many}
            onOpen={(open) => setToggled({ ...toggled, [group.id]: open })}
          />
        ))}
        {many && (
          <p role="status" className="fm-integrations-actions-none">
            {finding && groups.length === 0
              ? m.settingsIntegrationsActionNoMatch({ query: query.trim() })
              : ""}
          </p>
        )}
        {!finding && integration.events && integration.events.length > 0 && (
          <ul className="fm-integrations-actions">
            {integration.events.map((event) => (
              <li key={event.name} data-integration-event={event.name}>
                <span className="fm-integrations-action-label">
                  {integrationEventLabel(integration, event)}
                </span>
                <Badge tone="outline">{INTEGRATIONS_MCP_WORDS.events}</Badge>
                <span />
                <span />
              </li>
            ))}
          </ul>
        )}
      </section>
      <TaskYeses integration={integration} tasks={places.tasks} />
    </>
  );
}

/** An action answers to its own words, its name as the crew writes it, and its group's words. */
function matches(
  words: string,
  group: IntegrationActionGroup,
  action: IntegrationActionView,
): boolean {
  return [action.label, action.name, action.name.replaceAll("_", " "), group.label].some((text) =>
    text.toLocaleLowerCase().includes(words),
  );
}

/** One named group: its disclosure, how many of it are off, its one choice, and its actions. */
function ActionGroup({
  integration,
  places,
  onForget,
  onAction,
  onRule,
  onRules,
  group,
  found,
  open,
  onOpen,
}: ActionsProps & {
  group: IntegrationActionGroup & { actions: IntegrationActionView[] };
  /** The actions a search found in it, or null while nothing is searched for. */
  found: IntegrationActionView[] | null;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const listId = useId();
  const asker = integration.asker;
  const { actions } = group;
  const off = actions.filter((action) => !action.enabled).length;
  const drawn = found ?? (open ? actions : []);
  const title = (
    <>
      <span className="fm-integrations-group-label">{group.label}</span>
      <span className="fm-integrations-group-count">· {found?.length ?? actions.length}</span>
    </>
  );
  return (
    <div data-integration-group={group.id}>
      <div className="fm-integrations-group-head">
        {found ? (
          <span className="fm-integrations-group-title">{title}</span>
        ) : (
          <button
            type="button"
            className="fm-integrations-toggle fm-integrations-group-title"
            aria-expanded={open}
            aria-controls={listId}
            aria-label={m.settingsIntegrationsGroupLabel({
              group: group.label,
              count: actions.length,
            })}
            onClick={() => onOpen(!open)}
          >
            <Chevron open={open} />
            {title}
          </button>
        )}
        {off > 0 && off < actions.length && !found && (
          <span className="fm-integrations-group-off">
            {m.settingsIntegrationsGroupOff({ count: off })}
          </span>
        )}
        {onRules && !found && (
          <GroupChoice integration={integration} group={group} asker={asker} onRules={onRules} />
        )}
      </div>
      <ul
        id={listId}
        className="fm-integrations-actions"
        aria-label={group.label}
        hidden={drawn.length === 0}
      >
        {drawn.map((action) => (
          <Fragment key={action.name}>
            <li data-integration-action={action.name}>
              <span className="fm-integrations-action-label">
                {action.label}
                {action.blocked && (
                  <span
                    className="fm-integrations-action-blocked"
                    data-integration-action-blocked={action.name}
                  >
                    {m.integrationsMcpBlocked()}
                  </span>
                )}
              </span>
              <Badge tone="outline">{INTEGRATION_EFFECT_WORDS[action.effect]}</Badge>
              <ActionRule action={action} asker={asker} onRule={onRule} />
              <Switch
                checked={action.enabled}
                aria-label={m.settingsIntegrationsActionOn({ action: action.label })}
                onChange={(enabled) => onAction(action.name, enabled)}
              />
            </li>
            <ActionPlaceKept action={action} asker={asker} />
            <ActionPlaces
              integration={integration}
              action={action.name}
              places={places.places}
              onForget={onForget}
            />
          </Fragment>
        ))}
      </ul>
    </div>
  );
}

/**
 * A group's one choice. Asks you and Always allowed leave an action that
 * starts off as it is, since that one is turned on by itself, and Off
 * reaches every action (`integrationGroupChosen`). A group of nothing but
 * such actions is never offered Always allowed, so one choice never lets a
 * whole group of deletes run unasked.
 */
function GroupChoice({
  integration,
  group,
  asker,
  onRules,
}: {
  integration: IntegrationView;
  group: IntegrationActionGroup & { actions: IntegrationActionView[] };
  asker?: string;
  onRules: (choice: IntegrationRulesChoice) => void;
}) {
  const { actions } = group;
  const rule = integrationGroupRule(actions);
  const deletes = actions.every((action) => action.startsOff);
  const choose = (picked: IntegrationRule) => {
    const chosen = picked === "never" ? actions : integrationGroupChosen(actions);
    const tools = chosen.flatMap(({ name, tool }) => (tool ? [[name, tool] as const] : []));
    onRules({
      rule: picked,
      actions: chosen.map((action) => action.name),
      ...(integration.runsRevision ? { expected: integration.runsRevision } : {}),
      ...(tools.length > 0 ? { tools: Object.fromEntries(tools) } : {}),
    });
  };
  return (
    <select
      className="fm-integrations-group-choice"
      style={{ ...FIRSTMATE_SELECT_STYLE, fontFamily: "var(--font-ui)" }}
      aria-label={m.settingsIntegrationsGroupChoice({ group: group.label })}
      data-integration-group-choice={rule ?? PER_ACTION}
      value={rule ?? PER_ACTION}
      onChange={(event) => choose(event.currentTarget.value as IntegrationRule)}
    >
      {rule === null && (
        <option value={PER_ACTION} disabled>
          {m.settingsIntegrationsGroupMixed()}
        </option>
      )}
      <option value="ask">{ruleWords("ask", asker)}</option>
      {(!deletes || rule === "allow") && <option value="allow">{ruleWords("allow", asker)}</option>}
      <option value="never">{ruleWords("never", asker)}</option>
    </select>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ transform: open ? "rotate(180deg)" : "none" }}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}
