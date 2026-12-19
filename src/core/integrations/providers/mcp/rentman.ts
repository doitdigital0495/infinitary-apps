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

/** Every verb Rentman lists today that deletes. */
export const RENTMAN_REMOVE_VERBS: ReadonlySet<string> = new Set(["delete"]);

/**
 * The verbs Rentman lists today that change something, named so a test can
 * hold each to `change`; any other verb files there too, so this table adds
 * nothing to a call's rule.
 */
export const RENTMAN_CHANGE_VERBS: ReadonlySet<string> = new Set([
  "create",
  "update",
  "create_:addCustomRate",
  "create_:addEquipment",
  "create_:addFunctionFromDefault",
  "create_:addToCombination",
  "create_:archive",
  "create_:cancel",
  "create_:changeTimes",
  "create_:create",
  "create_:createFromTemplate",
  "create_:putInPlanning",
  "create_:reserveEquipment",
  "create_:setClient",
  "create_:setDefaultRate",
  "create_:setInFinancial",
  "create_:setLocation",
  "create_:setStatus",
  "create_:setType",
  "create_:takeOutOfPlanning",
  "create_:unarchive",
  "create_:update",
  "create_accessories",
  "create_alternatives",
  "create_appointmentcrew",
  "create_contactpersons",
  "create_costs",
  "create_crewavailability",
  "create_crewrates",
  "create_equipmentsetscontent",
  "create_payments",
  "create_projectequipmentgroup",
  "create_projectfunctiongroups",
  "create_projectfunctions",
  "create_projectrequestequipment",
  "create_projecttimes",
  "create_serialnumbers",
  "create_stockmovements",
  "create_subprojects",
  "create_subtasks",
  "create_suppliers",
  "create_taskassignments",
  "create_tasks",
  "create_timeregistration",
  "create_vehicles",
]);

/**
 * Which of the three verb actions a verb belongs to. A verb the tables do not
 * name is a change, so one Rentman adds later asks as a change; one that
 * names a delete or a removal, plain or as a named operation, is held with
 * the deletes instead, so a lasting yes to change never covers it.
 */
export function rentmanVerbAction(verb: string): "read" | "change" | "remove" {
  if (RENTMAN_READ_VERBS.has(verb)) return "read";
  if (RENTMAN_REMOVE_VERBS.has(verb)) return "remove";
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
  "Call read, change or remove with resource (the tool's name) and action (the verb); every other field is that resource's own, and the describe verb lists them. " +
  "read takes list, get, describe, list_<part> and named lookups such as get_:getInfo and create_:getAvailability; change takes create, update and named operations such as create_:setStatus; remove takes delete and starts switched off. " +
  "A verb sent to the wrong action is refused before anything runs. A verb Rentman adds later counts as a change. " +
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

/**
 * The four actions of a Rentman row, shown once its tools are known. `tools`
 * names what the server lists now: what it offers is read by the crew after
 * each description and binds no yes, so a tool Rentman adds keeps every one.
 */
export function rentmanActions(
  tools: readonly { tool: string; schema?: Record<string, unknown> }[],
): IntegrationActionSpec[] {
  if (tools.length === 0) return [];
  const resources = tools
    .map((tool) => tool.tool)
    .filter((name) => name !== RENTMAN_REPORT_TOOL)
    .sort();
  const hasReport = tools.some((tool) => tool.tool === RENTMAN_REPORT_TOOL);
  // i18n-exempt: words served to the crew, which stay English
  const offers = `Its resources now: ${resources.join(", ") || "none"}.`;
  const verbSchema = (verbs: readonly string[] | undefined, described: string) => ({
    type: "object",
    required: ["resource", "action"],
    properties: {
      resource: {
        type: "string",
        // i18n-exempt: words served to the crew, which stay English
        description: "The Rentman tool to call, such as projects or contacts.",
        ...(resources.length > 0 ? { enum: resources } : {}),
      },
      action: {
        type: "string",
        description: described,
        ...(verbs ? { examples: verbs.slice(0, 6) } : {}),
      },
    },
    additionalProperties: true,
  });
  const specs: IntegrationActionSpec[] = [
    {
      name: "read",
      label: m.integrationsRentmanActionRead(),
      effect: EFFECTS.read,
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Read from Rentman: call one of its resources with a read verb as action (list, get, describe, list_<part> such as list_files, or a lookup such as get_:getInfo or create_:getAvailability). Other fields are that resource's own; describe lists them.",
      offers,
      input: verbInput("read"),
      schema: verbSchema(
        [...RENTMAN_READ_VERBS],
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
        "Change something in Rentman: call one of its resources with create, update or a named operation as action (create_:setStatus, create_:cancel, create_:reserveEquipment, create_:createFromTemplate). Other fields are that resource's own. One yes covers one resource.",
      offers,
      input: verbInput("change"),
      schema: verbSchema(
        [...RENTMAN_CHANGE_VERBS],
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
      offers,
      input: verbInput("remove"),
      schema: verbSchema(["delete"], "delete"),
      noLasting: true,
      startsOff: true,
    },
  ];
  if (hasReport)
    specs.push({
      name: "report",
      label: m.integrationsRentmanActionReport(),
      effect: EFFECTS.report,
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Send Rentman feedback about a capability its MCP server lacks (its report_missing_capability tool). The words reach Rentman. It starts switched off and asks every time.",
      input: z.looseObject({}),
      schema: tools.find((tool) => tool.tool === RENTMAN_REPORT_TOOL)?.schema ?? {
        type: "object",
        additionalProperties: true,
      },
      noLasting: true,
      startsOff: true,
    });
  return specs;
}

/**
 * Where a Rentman action's call goes: the saved tool its `resource` names and
 * the arguments that tool takes (the input without its `resource`), or why it
 * goes nowhere.
 */
export function rentmanRoute(
  server: { name: string; tools: readonly McpSavedTool[] },
  action: string,
  input: unknown,
): { tool: McpSavedTool; arguments: Record<string, unknown> } | { refusal: string } {
  const routed = (RENTMAN_ACTIONS as readonly string[]).includes(action)
    ? rentmanCall(action, input, server.tools)
    : // i18n-exempt: words served to the crew, which stay English
      { refusal: `${server.name} has no action ${action}.` };
  if ("refusal" in routed) return routed;
  const tool = server.tools.find((entry) => entry.tool === routed.tool);
  return tool
    ? { tool, arguments: routed.arguments }
    : // i18n-exempt: words served to the crew, which stay English
      { refusal: `${server.name} has no resource ${routed.tool}.` };
}

/**
 * Where a Rentman action's call goes: the tool it names and the arguments
 * the tool takes (the input without its `resource`), or why it goes nowhere.
 */
export function rentmanCall(
  action: string,
  input: unknown,
  tools: readonly { tool: string }[],
): { tool: string; arguments: Record<string, unknown> } | { refusal: string } {
  const fields = (input ?? {}) as Record<string, unknown>;
  if (action === "report") {
    return tools.some((tool) => tool.tool === RENTMAN_REPORT_TOOL)
      ? { tool: RENTMAN_REPORT_TOOL, arguments: fields }
      : // i18n-exempt: words served to the crew, which stay English
        { refusal: `Rentman no longer lists ${RENTMAN_REPORT_TOOL}. Nothing ran.` };
  }
  const { resource, ...rest } = fields;
  const found = tools.find((tool) => tool.tool === resource);
  if (!found || found.tool === RENTMAN_REPORT_TOOL)
    return {
      // i18n-exempt: words served to the crew, which stay English
      refusal: `Rentman has no resource ${String(resource)}. Its resources: ${tools
        .map((tool) => tool.tool)
        .filter((name) => name !== RENTMAN_REPORT_TOOL)
        .join(", ")}. Nothing ran.`,
    };
  return { tool: found.tool, arguments: rest };
}
