import type { PanelIntegrationUse } from "@shared/personal/contracts";
import { undeclaredIntegrationMessage } from "@shared/personal/manifest";
import type { IntegrationAnswer, PanelCaller } from "./binding";
import type { IntegrationRow as Row } from "./connectionNames";
import { namedActions } from "./splitActions";

/**
 * The entry of a panel's manifest that names this row: the connection it
 * names by name, id or reference is the row's (docs/integrations.md,
 * "Names"), so a rename in Settings never strands it. `named` finds a name's
 * row, as the service does.
 */
export function panelUseOf(
  panel: PanelCaller,
  row: Row,
  named: (name: string) => Row | IntegrationAnswer,
): PanelIntegrationUse | undefined {
  return panel.uses.find((use) => {
    const found = named(use.integration);
    return "connection" in found && found.connection.id === row.connection.id;
  });
}

/**
 * Why a panel may not reach this row, action or event: its manifest names
 * neither. Undefined when it does. One wording, the lint's too.
 */
export function panelRefusalOf(
  panel: PanelCaller,
  row: Row,
  name: string,
  named: (name: string) => Row | IntegrationAnswer,
  what?: { action: string } | { event: string },
): IntegrationAnswer | undefined {
  const use = panelUseOf(panel, row, named);
  if (!use) return { text: undeclaredIntegrationMessage(name), refused: "refused" };
  if (what && "action" in what && !namedActions(row.connection, use.actions ?? []).has(what.action))
    return { text: undeclaredIntegrationMessage(name, what), refused: "refused" };
  if (what && "event" in what && !use.events?.includes(what.event))
    return { text: undeclaredIntegrationMessage(name, what), refused: "refused" };
  return undefined;
}
