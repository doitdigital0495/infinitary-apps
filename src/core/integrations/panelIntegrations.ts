import type { IntegrationAnswer, IntegrationCaller, IntegrationLook, PanelCaller } from "./binding";
import type { IntegrationConnectionNames, IntegrationRow as Row } from "./connectionNames";
import { panelUseOf } from "./panelReach";
import {
  IntegrationRefusal,
  isIntegrationAnswer,
  type PanelIntegrationsReach,
} from "./serviceTypes";
import { namedActions } from "./splitActions";

/**
 * A panel's reach (`IntegrationsService.forPanel`), built over what the
 * service hands it: it narrows the answers every caller gets to what the
 * manifest names and keeps no state of its own, so the service stays the one door.
 */
export type PanelReachHost = {
  rows: () => Row[];
  rosterEntry: (row: Row, only: ReadonlySet<string>) => Record<string, unknown>;
  find: (name: string) => Row | IntegrationAnswer;
  show: (
    name: string,
    action: string | undefined,
    only: ReadonlySet<string>,
  ) => Record<string, unknown> | IntegrationAnswer;
  call: (
    caller: IntegrationCaller,
    name: string,
    action: string,
    input: unknown,
  ) => Promise<IntegrationAnswer>;
  look: (
    id: string,
    event: string,
    cursor: string | null,
    filter: Record<string, string> | undefined,
    connection: string,
    reader: IntegrationCaller,
  ) => Promise<IntegrationLook>;
  redact: (text: string) => string;
  names: IntegrationConnectionNames;
  panelRefusal: (
    panel: PanelCaller,
    row: Row,
    what?: { action: string } | { event: string },
  ) => IntegrationAnswer | undefined;
  panelNamed: (name: string) => Row | IntegrationAnswer;
};

export function panelIntegrationsReach(
  host: PanelReachHost,
  panel: PanelCaller,
): PanelIntegrationsReach {
  const caller: IntegrationCaller = { kind: "panel", panel };
  const narrowed = (row: Row) => {
    const use = panelUseOf(panel, row, host.panelNamed);
    return use
      ? {
          actions: namedActions(row.connection, use.actions ?? []),
          events: new Set(use.events ?? []),
        }
      : undefined;
  };
  return {
    list: () =>
      host.rows().flatMap((row) => {
        const use = narrowed(row);
        if (!use) return [];
        const entry = host.rosterEntry(row, use.actions);
        return [
          {
            ...entry,
            ...(entry.events
              ? { events: (entry.events as string[]).filter((event) => use.events.has(event)) }
              : {}),
          },
        ];
      }),
    show: (name, action) => {
      const row = host.find(name);
      if (!("connection" in row)) return row;
      const unnamed = host.panelRefusal(panel, row, action === undefined ? undefined : { action });
      if (unnamed) return unnamed;
      const use = narrowed(row);
      const shown = host.show(name, action, use?.actions ?? new Set());
      if (isIntegrationAnswer(shown) || !use) return shown;
      const { keys: _keys, ...rest } = shown;
      return {
        ...rest,
        ...(shown.events
          ? {
              events: (shown.events as { name: string; listen?: string }[])
                .filter((event) => use.events.has(event.name))
                .map(({ listen: _listen, ...event }) => event),
            }
          : {}),
      };
    },
    call: (name, action, input) => host.call(caller, name, action, input),
    look: async (name, event, cursor) => {
      const row = host.find(name);
      if (!("connection" in row)) return row;
      const unnamed = host.panelRefusal(panel, row, { event });
      if (unnamed) return unnamed;
      const read = (failure: string | null) =>
        panel.reads?.(
          {
            kind: "event",
            integration: row.connection.id,
            place: host.names.rowName(row),
            event,
          },
          failure,
          (row.connection.events?.find((spec) => spec.name === event)?.every ?? 0) * 60_000,
        );
      try {
        const look = await host.look(row.connection.id, event, cursor, undefined, row.ref, caller);
        read(null);
        return look;
      } catch (error) {
        // The app's own refusal - paused, removed, no such event - is no failed read.
        if (!(error instanceof IntegrationRefusal))
          read(host.redact(error instanceof Error ? error.message : String(error)));
        return {
          text: host.redact(error instanceof Error ? error.message : String(error)),
          refused: "refused",
        };
      }
    },
    every: (name, event) => {
      const row = host.find(name);
      if (!("connection" in row) || host.panelRefusal(panel, row, { event })) return undefined;
      return row.connection.events?.find((spec) => spec.name === event)?.every;
    },
  };
}
