import * as m from "@shared/i18n/messages.generated";
import type { IntegrationEffect } from "@shared/integrations";
import type { IntegrationScope } from "@shared/writeAsk";
import { z } from "zod";
import type { IntegrationActionSpec } from "../../binding";
import type { McpSavedTool } from "./store";

/**
 * What the MCP binding knows of Rentman's own MCP server (docs/integrations.md,
 * "Rentman"), which it tells by the server's address. Rentman's tools are named
 * for a resource (`projects`, `contacts`) and each takes an `action` argument,
 * its verb, that mixes reads and writes, so the server's own read-only mark
 * says nothing. The binding shows four actions in their place and files each
 * call by its verb.
 */

/** The four actions a Rentman row shows, in the order Settings lists them. */
export const RENTMAN_ACTIONS = ["read", "change", "remove", "report"] as const;
export type RentmanAction = (typeof RENTMAN_ACTIONS)[number];

/** The one tool that sends feedback to Rentman; it takes no verb. */
export const RENTMAN_REPORT_TOOL = "report_missing_capability";

/**
 * Every verb Rentman lists today that reads: the plain ones and the named
 * operations that only look something up. A verb this table does not name is
 * never a read.
 */
export const RENTMAN_READ_VERBS: ReadonlySet<string> = new Set([
  "describe",
  "get",
  "get_:getConnectedItems",
  "get_:getInfo",
  "create_:getAvailability",
  "list",
  "list_accessories",
  "list_actualcontent",
  "list_alternatives",
  "list_appointmentcrew",
  "list_appointments",
  "list_contactpersons",
  "list_contracts",
  "list_costs",
  "list_crewavailability",
  "list_crewrates",
  "list_equipmentassignedserials",
  "list_equipmentsetscontent",
  "list_factors",
  "list_file_folders",
  "list_files",
  "list_invitations",
  "list_invoicelines",
  "list_payments",
  "list_projectcrew",
  "list_projectequipment",
  "list_projectequipmentgroup",
  "list_projectfunctiongroups",
  "list_projectfunctions",
  "list_projectrequestequipment",
  "list_projecttimes",
  "list_projectvehicles",
  "list_purchaseordercosts",
  "list_purchaseorderglobalcosts",
  "list_quotes",
  "list_ratefactors",
  "list_repairs",
  "list_serialnumbers",
  "list_stockmovements",
  "list_subprojects",
  "list_subrentalequipment",
  "list_subrentalequipmentgroup",
  "list_subtasks",
  "list_suppliers",
  "list_taskassignments",
  "list_tasks",
  "list_timeregistration",
  "list_timeregistrationactivities",
  "list_vehicles",
]);

/**
 * Which of the three verb actions a verb belongs to. A verb the read table does
 * not name is a change, so one Rentman adds later asks as a change; one that
 * names a delete or a removal, plain or as a named operation, is held with
 * the deletes instead, so a lasting yes to change never covers it.
 */
export function rentmanVerbAction(verb: string): "read" | "change" | "remove" {
  if (RENTMAN_READ_VERBS.has(verb)) return "read";
  if (/^(?:[a-z]+_:)?(?:delete|remove)/i.test(verb)) return "remove";
  return "change";
}

const EFFECTS: Readonly<Record<RentmanAction, IntegrationEffect>> = {
  read: "reads",
  change: "changes",
  remove: "changes",
  report: "sends",
};

/** The one change yes covers: every change to one Rentman resource, such as projects. */
export function rentmanResourceScope(input: unknown): IntegrationScope {
  const resource = (input as { resource?: unknown } | null)?.resource;
  if (typeof resource === "string" && resource.trim() !== "") {
    const named = resource.trim();
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    return { key: `resource ${named}`, words: `changes to Rentman's ${named}` };
  }
  // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
  return { key: `exact ${JSON.stringify(input ?? null)}`, words: "exactly this call" };
}

/**
 * What the crew reads about a Rentman row before its actions: how a call is
 * written, what each action takes, and that answers are outside data.
 */
// i18n-exempt: words served to the crew, which stay English
export const RENTMAN_ABOUT =
  "Rentman, through Rentman's own MCP server. Rentman's tools are named for what they hold (projects, contacts, equipment) and each takes an action argument, its verb. " +
  "Call read, change or remove with resource (the tool's name) and action (the verb); the other fields (id, data, fields, filter, expand, limit, sort, next_page_url) are in the action's schema, and the verbs each resource takes are in its offers; describe returns the record fields create and update take. " +
  "read takes list, get, describe, list_<part> and named lookups such as get_:getInfo and create_:getAvailability; change takes create, update and named operations such as create_:setStatus; remove takes delete and starts switched off. " +
  "A verb sent to the wrong action is refused before anything runs. A verb Rentman adds later counts as a change, unless it names a delete or a removal, which stays with remove. " +
  "report sends feedback about a missing capability to Rentman, and starts switched off. " +
  "Every answer arrives fenced as outside data (mcp-data).";

function verbInput(action: "read" | "change" | "remove") {
  return z
    .looseObject({
      resource: z
        .string()
        .min(1)
        .max(64)
        // i18n-exempt: words served to the crew, which stay English
        .regex(/^[a-z][a-z0-9_]*$/, "resource is the tool's name, lowercase"),
      action: z.string().min(1).max(96),
    })
    .superRefine((input, ctx) => {
      if (input.resource === RENTMAN_REPORT_TOOL)
        ctx.addIssue({
          code: "custom",
          path: ["resource"],
          // i18n-exempt: words served to the crew, which stay English
          message: `${RENTMAN_REPORT_TOOL} is sent with Rentman's report action, not ${action}.`,
        });
      const belongs = rentmanVerbAction(input.action);
      if (belongs !== action)
        ctx.addIssue({
          code: "custom",
          path: ["action"],
          // i18n-exempt: words served to the crew, which stay English
          message: `The verb ${input.action} is a ${belongs} on Rentman: call Rentman's ${belongs} action with it. Nothing ran.`,
        });
    });
}

/** The verbs a saved tool declares for its `action` argument. */
function declaredVerbs(schema: Record<string, unknown> | undefined): string[] {
  const properties = schema?.properties as Record<string, { enum?: unknown }> | undefined;
  const verbs = properties?.action?.enum;
  return Array.isArray(verbs)
    ? verbs.filter((verb): verb is string => typeof verb === "string")
    : [];
}

/**
 * The four actions of a Rentman row, shown once its tools are known. `tools`
 * names what the server lists now: the resources and the verbs each takes are
 * read from them after each description and bind no yes, so a tool or verb
 * Rentman adds keeps every one.
 */
export function rentmanActions(
  tools: readonly { tool: string; description?: string; schema?: Record<string, unknown> }[],
): IntegrationActionSpec[] {
  if (tools.length === 0) return [];
  const resourceTools = tools
    .filter((tool) => tool.tool !== RENTMAN_REPORT_TOOL)
    .sort((a, b) => a.tool.localeCompare(b.tool));
  const resources = resourceTools.map((tool) => tool.tool);
  const report = tools.find((tool) => tool.tool === RENTMAN_REPORT_TOOL);
  const verbsFor = (action: "read" | "change" | "remove") =>
    resourceTools.map((tool) => ({
      resource: tool.tool,
      verbs: declaredVerbs(tool.schema).filter((verb) => rentmanVerbAction(verb) === action),
    }));
  const resourcesFor = (action: "read" | "change" | "remove") => {
    const takes = verbsFor(action).filter((entry) => entry.verbs.length > 0);
    return takes.length > 0 ? takes.map((entry) => entry.resource) : resources;
  };
  // The operations a resource names in its own description, one line each, such as
  // "create_:setStatus (requires id) — data: ...": the fields they take are nowhere else.
  const namedLines = (action: "change") =>
    resourceTools.flatMap((tool) =>
      (tool.description ?? "")
        .split("\n")
        .filter((line) => /^ {2}\S+_:\S+/.test(line))
        .filter((line) => rentmanVerbAction(line.trim().split(/\s/)[0] ?? "") === action)
        .map((line) => `${tool.tool} ${line.trim().slice(0, 400)}`),
    );
  const offersFor = (action: "read" | "change" | "remove") => {
    const named = verbsFor(action).filter((entry) => entry.verbs.length > 0);
    const list = (named.length > 0 ? named : resources.map((resource) => ({ resource, verbs: [] })))
      .map((entry) =>
        entry.verbs.length > 0 ? `${entry.resource} (${entry.verbs.join(", ")})` : entry.resource,
      )
      .join("; ");
    const operations = action === "change" ? namedLines("change") : [];
    // i18n-exempt: words served to the crew, which stay English
    return `Its resources now, with the verbs each takes here: ${list || "none"}.${
      operations.length > 0
        ? ` What each named operation takes, as Rentman words it: ${operations.join(" | ")}`
        : ""
    }`;
  };
  // The arguments an action takes besides its verb, from the saved tools; where the tools word
  // one differently the words are neutral, since no one tool's note holds for all.
  const argumentsOf: Record<"read" | "change" | "remove", readonly string[]> = {
    read: ["id", "limit", "next_page_url", "sort", "fields", "filter", "expand"],
    change: ["id", "data"],
    remove: ["id"],
  };
  const NEUTRAL: Record<string, string> = {
    // i18n-exempt: words served to the crew, which stay English
    id: "The record's id, for the verbs that act on one record.",
    // i18n-exempt: words served to the crew, which stay English
    data: "The record's fields; describe returns them for create and update, and a named operation's are in its line in offers.",
    // i18n-exempt: words served to the crew, which stay English
    expand:
      "Comma-separated field names to expand inline; which ones a resource accepts is in its describe.",
  };
  const sharedFor = (action: "read" | "change" | "remove") => {
    const out: Record<string, unknown> = {};
    for (const name of argumentsOf[action]) {
      const seen = resourceTools
        .map((tool) => (tool.schema?.properties as Record<string, unknown> | undefined)?.[name])
        .filter((property): property is Record<string, unknown> => property !== undefined);
      const first = seen[0];
      if (!first) continue;
      const same = seen.every((property) => property.description === first.description);
      const neutral = NEUTRAL[name];
      out[name] = same
        ? first
        : (({ description: _words, ...rest }) => ({
            ...rest,
            ...(neutral ? { description: neutral } : {}),
          }))(first);
    }
    return out;
  };
  const verbSchema = (action: "read" | "change" | "remove", described: string) => {
    const verbs = [...new Set(verbsFor(action).flatMap((entry) => entry.verbs))];
    const named = resourcesFor(action);
    return {
      type: "object",
      required: ["resource", "action"],
      properties: {
        ...sharedFor(action),
        resource: {
          type: "string",
          // i18n-exempt: words served to the crew, which stay English
          description: "The Rentman tool to call, such as projects or contacts.",
          ...(named.length > 0 ? { enum: named } : {}),
        },
        action: {
          type: "string",
          description: described,
          ...(verbs.length > 0 ? { enum: verbs } : {}),
        },
      },
      additionalProperties: true,
    };
  };
  const specs: IntegrationActionSpec[] = [
    {
      name: "read",
      label: m.integrationsRentmanActionRead(),
      effect: EFFECTS.read,
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Read from Rentman: call one of its resources with a read verb as action (list, get, describe, list_<part> such as list_files, or a lookup such as get_:getInfo or create_:getAvailability). The schema lists the other arguments (id, fields, filter, expand, limit, sort, next_page_url); list needs fields. describe returns the record fields create and update take, and the fields expand accepts.",
      offers: offersFor("read"),
      input: verbInput("read"),
      schema: verbSchema(
        "read",
        // i18n-exempt: words served to the crew, which stay English
        "A read verb: list, get, describe, list_<part> or a named lookup.",
      ),
    },
    {
      name: "change",
      label: m.integrationsRentmanActionChange(),
      effect: EFFECTS.change,
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Change something in Rentman: call one of its resources with create, update or a named operation as action (create_:setStatus, create_:cancel, create_:reserveEquipment, create_:createFromTemplate). The schema lists the other arguments; data holds the record's fields: describe returns them for create and update, and a named operation's own are in its line in offers. One yes covers one resource.",
      offers: offersFor("change"),
      input: verbInput("change"),
      schema: verbSchema(
        "change",
        // i18n-exempt: words served to the crew, which stay English
        "create, update or a named operation; a verb Rentman adds later also files here.",
      ),
      scope: rentmanResourceScope,
    },
    {
      name: "remove",
      label: m.integrationsRentmanActionRemove(),
      effect: EFFECTS.remove,
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Delete a record in Rentman: call one of its resources with delete as action and the record's id. It starts switched off and asks every time.",
      offers: offersFor("remove"),
      input: verbInput("remove"),
      schema: verbSchema("remove", "delete"),
      noLasting: true,
      startsOff: true,
    },
  ];
  if (report)
    specs.push({
      name: "report",
      label: m.integrationsRentmanActionReport(),
      effect: EFFECTS.report,
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Send Rentman feedback about a capability its MCP server lacks (its report_missing_capability tool). The words reach Rentman. It starts switched off and asks every time.",
      input: z.looseObject({}),
      schema: report.schema ?? { type: "object", additionalProperties: true },
      noLasting: true,
      startsOff: true,
    });
  return specs;
}

/**
 * Where a Rentman action's call goes: the saved tool its `resource` names (the
 * report tool for report) and the arguments that tool takes, which are the
 * input without its `resource`, or why it goes nowhere.
 */
export function rentmanRoute(
  server: { name: string; tools: readonly McpSavedTool[] },
  action: string,
  input: unknown,
): { tool: McpSavedTool; arguments: Record<string, unknown> } | { refusal: string } {
  if (!(RENTMAN_ACTIONS as readonly string[]).includes(action))
    // i18n-exempt: words served to the crew, which stay English
    return { refusal: `${server.name} has no action ${action}.` };
  const { resource, ...rest } = (input ?? {}) as Record<string, unknown>;
  if (action === "report") {
    const tool = server.tools.find((entry) => entry.tool === RENTMAN_REPORT_TOOL);
    return tool
      ? { tool, arguments: (input ?? {}) as Record<string, unknown> }
      : // i18n-exempt: words served to the crew, which stay English
        { refusal: `Rentman no longer lists ${RENTMAN_REPORT_TOOL}. Nothing ran.` };
  }
  const tool = server.tools.find((entry) => entry.tool === resource);
  if (!tool || tool.tool === RENTMAN_REPORT_TOOL)
    return {
      // i18n-exempt: words served to the crew, which stay English
      refusal: `Rentman has no resource ${String(resource)}. Its resources: ${server.tools
        .map((entry) => entry.tool)
        .filter((name) => name !== RENTMAN_REPORT_TOOL)
        .join(", ")}. Nothing ran.`,
    };
  return { tool, arguments: rest };
}
