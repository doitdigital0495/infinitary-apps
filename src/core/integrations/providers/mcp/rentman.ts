import { createHash } from "node:crypto";
import { currentLanguage } from "@shared/i18n/current";
import * as m from "@shared/i18n/messages.generated";
import type { IntegrationScope } from "@shared/writeAsk";
import { z } from "zod";
import type { IntegrationActionSpec, IntegrationSplit } from "../../binding";
import { RENTMAN_GROUPS, rentmanLabel } from "./rentmanLabels";
import {
  RENTMAN_DESCRIBE,
  RENTMAN_NAMED_ACTIONS,
  type RentmanNamedAction,
  type RentmanPair,
  rentmanActionOf,
  rentmanUnknownKind,
} from "./rentmanTable";
import type { McpSavedTool } from "./store";

/**
 * What the MCP binding knows of Rentman's own MCP server (docs/integrations.md,
 * "Rentman"), which it tells by the server's address. Rentman's tools are named
 * for a resource (`projects`, `contacts`) and each takes an `action` argument,
 * its verb, that mixes reads and writes, so the server's own read-only mark
 * says nothing. The binding shows an action per record type and per thing done
 * to it in their place (`rentmanTable.ts`).
 */

/** The one tool that sends feedback to Rentman; it takes no verb. */
export const RENTMAN_REPORT_TOOL = "report_missing_capability";

/** The actions that hold the calls Rentman added since the table was written, by what they do. */
export const RENTMAN_OTHER = {
  read: "other_read",
  change: "other_change",
  delete: "other_delete",
} as const;
type OtherKind = keyof typeof RENTMAN_OTHER;

/** The words each of the four broad actions was shipped with, which a yes kept for one is bound to. */
// i18n-exempt: an earlier build's served words, matched against kept yeses
const WAS = {
  read: "Read from Rentman: call one of its resources with a read verb as action (list, get, describe, list_<part> such as list_files, or a lookup such as get_:getInfo or create_:getAvailability). The schema lists the other arguments (id, fields, filter, expand, limit, sort, next_page_url); list needs fields. describe returns the record fields create and update take, and the fields expand accepts.",
  change:
    "Change something in Rentman: call one of its resources with create, update or a named operation as action (create_:setStatus, create_:cancel, create_:reserveEquipment, create_:createFromTemplate). The schema lists the other arguments; data holds the record's fields: describe returns them for create and update, and a named operation's own are in its line in offers. One yes covers one resource.",
  remove:
    "Delete a record in Rentman: call one of its resources with delete as action and the record's id. It starts switched off and asks every time.",
  report:
    "Send Rentman feedback about a capability its MCP server lacks (its report_missing_capability tool). The words reach Rentman. It starts switched off and asks every time.",
} as const;

/**
 * What the crew reads about a Rentman row before its actions: how a call is
 * written, how the actions are named, and that answers are outside data.
 */
// i18n-exempt: words served to the crew, which stay English
export const RENTMAN_ABOUT =
  "Rentman, through Rentman's own MCP server. Each action is named for the record type it touches: read_<records>, create_<records>, update_<records> and delete_<records>, such as read_costs or create_tasks, and project and planning operations have names of their own, such as set_project_status. " +
  "Rentman reaches one record type through several of its tools: a project's costs are read_costs with resource projects and action list_costs, every cost is read_costs with resource costs and action list. " +
  "Where an action makes more than one call its schema asks for resource (the tool's name) and action (its verb), and its offers list the pairs; where it makes one, leave both out. The other fields (id, data, fields, filter, expand, limit, sort, next_page_url) are in each action's schema. " +
  `${RENTMAN_DESCRIBE} returns the record fields create and update take. ` +
  "The deletes start switched off and ask every time, and so does report_missing_capability, which sends feedback about a missing capability to Rentman. " +
  "A call Rentman adds later that none of these covers is under other_read, other_change or other_delete. " +
  "Every answer arrives fenced as outside data (mcp-data).";

type RentmanTool = { tool: string; description?: string; schema?: Record<string, unknown> };

const propertiesOf = (tool: RentmanTool) =>
  (tool.schema?.properties ?? {}) as Record<string, Record<string, unknown> | undefined>;

/** The verbs a saved tool declares for its `action` argument. */
function declaredVerbs(tool: RentmanTool): string[] {
  const verbs = propertiesOf(tool).action?.enum;
  return Array.isArray(verbs)
    ? verbs.filter((verb): verb is string => typeof verb === "string")
    : [];
}

/** The calls the server lists now, by the action each belongs to; those of no named action by what they do. */
function offeredPairs(tools: readonly RentmanTool[]) {
  const named = new Map<string, RentmanPair[]>();
  const other: Record<OtherKind, RentmanPair[]> = { read: [], change: [], delete: [] };
  const known = new Map<string, RentmanPair[]>();
  for (const pair of RENTMAN_NAMED_ACTIONS.flatMap((action) => action.pairs))
    known.set(pair.resource, [...(known.get(pair.resource) ?? []), pair]);
  for (const tool of tools) {
    if (tool.tool === RENTMAN_REPORT_TOOL) continue;
    const resource = tool.tool;
    const declared = declaredVerbs(tool).map((verb) => ({ resource, verb }));
    const pairs = declared.length > 0 ? declared : (known.get(resource) ?? []);
    for (const pair of pairs) {
      const action = rentmanActionOf(resource, pair.verb);
      if (action) named.set(action.name, [...(named.get(action.name) ?? []), pair]);
      else other[rentmanUnknownKind(pair.verb)].push(pair);
    }
    // A new tool that lists no verbs is judged by its name; one that takes a verb without saying
    // which could delete with it.
    if (pairs.length === 0)
      other[propertiesOf(tool).action ? "delete" : rentmanUnknownKind(resource)].push({
        resource,
        verb: "",
      });
  }
  return { named, other };
}

const callWords = ({ resource, verb }: RentmanPair) => (verb ? `${resource} ${verb}` : resource);

/**
 * An action's input: `resource` and `action` pick one of its calls, and what
 * the caller left out is filled in when only one fits, so an approval card and
 * the call it runs name both. A call of another action is refused by name.
 */
function callInput(name: string, pairs: readonly RentmanPair[]) {
  return z
    .looseObject({
      resource: z.string().max(64).optional(),
      action: z.string().max(96).optional(),
    })
    .transform(({ resource, action, ...rest }, ctx) => {
      const fits = pairs.filter(
        (pair) =>
          (resource === undefined || pair.resource === resource) &&
          (action === undefined || pair.verb === action || pair.verb === ""),
      );
      const [only] = fits;
      if (only && fits.length === 1) {
        const verb = only.verb || action;
        return { resource: only.resource, ...(verb ? { action: verb } : {}), ...rest };
      }
      const right =
        resource !== undefined && action !== undefined
          ? rentmanActionOf(resource, action)?.name
          : undefined;
      const choices = (fits.length > 0 ? fits : pairs).map(callWords).join("; ");
      ctx.addIssue({
        code: "custom",
        path: resource === undefined ? ["resource"] : ["action"],
        // i18n-exempt: words served to the crew, which stay English
        message: `${
          fits.length > 0
            ? `${name} makes more than one such call: say which with resource and action.`
            : `${[resource, action].filter((word) => word !== undefined).join(" ")} is not a call of ${name}.${
                right && right !== name ? ` It is ${right}'s: call that action.` : ""
              }`
        } Its calls, as resource and action: ${choices}. Nothing ran.`,
      });
      return z.NEVER;
    });
}

/** What a call of this verb takes besides `resource` and `action`, as Rentman's tools name it. */
function argumentsOf(verb: string): readonly string[] {
  if (verb === "describe") return [];
  if (verb === "get") return ["id", "fields", "expand"];
  if (verb === "list") return ["limit", "next_page_url", "sort", "fields", "filter", "expand"];
  if (verb.startsWith("list_")) return ["id", ...argumentsOf("list")];
  if (verb === "create" || verb === "create_:create") return ["data"];
  if (verb === "delete") return ["id"];
  return ["id", "data"];
}

/** The words of an argument whose own differ between the tools an action calls. */
// i18n-exempt: words served to the crew, which stay English
const NEUTRAL: Readonly<Record<string, string>> = {
  id: "The record's id. For a call under another record, such as projects list_costs or projects create_costs, that record's id.",
  data: `The record's fields; ${RENTMAN_DESCRIBE} returns them for create and update.`,
  expand: `Comma-separated field names to expand inline; which ones a record type accepts is in its ${RENTMAN_DESCRIBE}.`,
};

/** The arguments an action's calls take, in the tools' own words where they all say the same. */
function callSchema(
  pairs: readonly RentmanPair[],
  toolNamed: (resource: string) => RentmanTool | undefined,
  needsId: boolean,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const { resource, verb } of pairs)
    for (const name of argumentsOf(verb)) {
      const tool = toolNamed(resource);
      const property = tool && propertiesOf(tool)[name];
      if (!property) continue;
      const seen = properties[name] as Record<string, unknown> | undefined;
      if (!seen) properties[name] = property;
      else if (seen.description !== property.description) {
        const { description: _words, ...rest } = seen;
        const neutral = NEUTRAL[name];
        properties[name] = { ...rest, ...(neutral ? { description: neutral } : {}) };
      }
    }
  const resources = [...new Set(pairs.map((pair) => pair.resource))];
  const verbs = [...new Set(pairs.map((pair) => pair.verb).filter((verb) => verb !== ""))];
  const required: string[] = [];
  if (resources.length > 1) {
    required.push("resource");
    // i18n-exempt: words served to the crew, which stay English
    const description = "The Rentman tool to call.";
    properties.resource = { type: "string", description, enum: resources };
  }
  if (verbs.length > 1) {
    required.push("action");
    // i18n-exempt: words served to the crew, which stay English
    const description = "What to do with it, a verb that resource takes.";
    properties.action = { type: "string", description, enum: verbs };
  }
  if (needsId && properties.id) required.push("id");
  return {
    type: "object",
    ...(required.length > 0 ? { required } : {}),
    properties,
    additionalProperties: true,
  };
}

/**
 * The calls an action makes now, and what each named operation takes, as
 * Rentman words it in its tool's description ("create_:setStatus (requires
 * id) — data: ..."): the fields those take are nowhere else.
 */
function offersOf(
  pairs: readonly RentmanPair[],
  toolNamed: (resource: string) => RentmanTool | undefined,
): string {
  const operations = pairs
    .filter((pair) => pair.verb.includes("_:"))
    .flatMap(({ resource, verb }) =>
      (toolNamed(resource)?.description ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.split(/\s/)[0] === verb)
        .map((line) => `${resource} ${line}`),
    );
  // i18n-exempt: words served to the crew, which stay English
  return `Its calls now, as resource and action: ${pairs.map(callWords).join("; ")}.${
    // i18n-exempt: words served to the crew, which stay English
    operations.length > 0 ? ` In Rentman's words: ${operations.join(" | ")}` : ""
  }`;
}

/** One call Rentman added since is one place, so a lasting yes to it covers no other. */
function otherCallScope(input: unknown): IntegrationScope {
  const { resource, action } = (input ?? {}) as { resource?: string; action?: string };
  const call = callWords({ resource: resource ?? "", verb: action ?? "" });
  // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
  return { key: `call ${call}`, words: `${call} in Rentman` };
}

/** Marks the calls a yes or a switch was given for, so one Rentman adds later ends it. */
const pairsMark = (pairs: readonly RentmanPair[]) =>
  createHash("sha256")
    .update(JSON.stringify(pairs.map(callWords).sort()))
    .digest("hex");

/** A row's actions by the tool list they were built from; every read of a row asks for all of them again. */
const built = new WeakMap<
  readonly RentmanTool[],
  { language: string; specs: readonly IntegrationActionSpec[] }
>();

/** A Rentman row's actions, in the language the app speaks now. */
export function rentmanActions(tools: readonly RentmanTool[]): readonly IntegrationActionSpec[] {
  const language = currentLanguage();
  const kept = built.get(tools);
  if (kept?.language === language) return kept.specs;
  const specs = buildActions(tools);
  built.set(tools, { language, specs });
  return specs;
}

/**
 * The actions of a Rentman row, shown once its tools are known: each named
 * action that makes at least one call the server lists, feedback, and the
 * calls no named action makes. What the server lists goes in `offers` and the
 * schema, which bind no yes, so a named action keeps its own.
 */
function buildActions(tools: readonly RentmanTool[]): IntegrationActionSpec[] {
  if (tools.length === 0) return [];
  const byTool = new Map(tools.map((tool) => [tool.tool, tool]));
  const toolNamed = (resource: string) => byTool.get(resource);
  const { named, other } = offeredPairs(tools);
  const callParts = (name: string, pairs: readonly RentmanPair[], needsId = false) => ({
    offers: offersOf(pairs, toolNamed),
    input: callInput(name, pairs),
    schema: callSchema(pairs, toolNamed, needsId),
  });
  const specOf = (
    action: RentmanNamedAction,
    pairs: readonly RentmanPair[],
  ): IntegrationActionSpec => ({
    name: action.name,
    label: rentmanLabel(action),
    group: RENTMAN_GROUPS[action.kind](),
    effect: action.kind === "read" ? "reads" : "changes",
    description: action.description,
    ...callParts(action.name, pairs, action.kind === "update" || action.kind === "delete"),
    ...(action.kind === "delete" ? { noLasting: true as const, startsOff: true as const } : {}),
  });
  const specs = RENTMAN_NAMED_ACTIONS.flatMap((action) => {
    const pairs = named.get(action.name);
    return pairs ? [specOf(action, pairs)] : [];
  });
  const report = byTool.get(RENTMAN_REPORT_TOOL);
  if (report)
    specs.push({
      name: RENTMAN_REPORT_TOOL,
      label: m.integrationsRentmanActionReport(),
      group: RENTMAN_GROUPS.report(),
      effect: "sends",
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Send Rentman feedback about a capability its MCP server lacks. The words reach Rentman. It starts switched off and asks every time.",
      input: z.looseObject({}),
      schema: report.schema ?? { type: "object", additionalProperties: true },
      noLasting: true,
      startsOff: true,
    });
  if (other.read.length > 0)
    specs.push({
      name: RENTMAN_OTHER.read,
      label: m.rentmanOtherRead(),
      group: RENTMAN_GROUPS.other(),
      effect: "reads",
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Read what Rentman has added since its other actions were named: a record type none of them covers yet.",
      ...callParts(RENTMAN_OTHER.read, other.read),
    });
  if (other.change.length > 0)
    specs.push({
      name: RENTMAN_OTHER.change,
      label: m.rentmanOtherChange(),
      group: RENTMAN_GROUPS.other(),
      effect: "changes",
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Make a call Rentman has added since its other actions were named and that is not known to only read. A yes covers the calls Rentman lists now.",
      ...callParts(RENTMAN_OTHER.change, other.change),
      consentId: pairsMark(other.change),
      scope: otherCallScope,
    });
  if (other.delete.length > 0)
    specs.push({
      name: RENTMAN_OTHER.delete,
      label: m.rentmanOtherDelete(),
      group: RENTMAN_GROUPS.other(),
      effect: "changes",
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Delete or remove something with a call Rentman has added since its other actions were named. It starts switched off, again whenever Rentman adds one, and asks every time.",
      ...callParts(RENTMAN_OTHER.delete, other.delete),
      consentId: pairsMark(other.delete),
      noLasting: true,
      startsOff: true,
    });
  return specs;
}

/** The broad action a call belonged to while Rentman had four. */
type Broad = "read" | "change" | "remove";
const BROAD: Readonly<Record<RentmanNamedAction["kind"], Broad>> = {
  read: "read",
  create: "change",
  update: "change",
  project: "change",
  delete: "remove",
};
const OTHER_BROAD: Readonly<Record<OtherKind, Broad>> = {
  read: "read",
  change: "change",
  delete: "remove",
};

/** The named action an input written for `broad` means: its resource and verb say which. */
function resolveBroad(broad: Broad, input: unknown): ReturnType<IntegrationSplit["resolve"]> {
  const { resource, action: verb } = (input ?? {}) as Record<string, unknown>;
  if (typeof resource !== "string" || typeof verb !== "string")
    return {
      // i18n-exempt: words served to the crew, which stay English
      refused: `Call the one named for the record type, or send ${broad} with resource and action. Nothing ran.`,
    };
  const named = rentmanActionOf(resource, verb);
  const kind = rentmanUnknownKind(verb);
  const action = named?.name ?? RENTMAN_OTHER[kind];
  const belongs = named ? BROAD[named.kind] : OTHER_BROAD[kind];
  return belongs === broad
    ? { action, input }
    : {
        // i18n-exempt: words served to the crew, which stay English
        refused: `${resource} ${verb} was never a ${broad}: call ${action} with it. Nothing ran.`,
      };
}

const broadSplit = (name: Broad): IntegrationSplit => ({
  name,
  was: { descriptions: [WAS[name]], effect: name === "read" ? "reads" : "changes" },
  covers: [
    ...RENTMAN_NAMED_ACTIONS.filter((action) => BROAD[action.kind] === name).map(
      (action) => action.name,
    ),
    ...(["read", "change", "delete"] as const)
      .filter((kind) => OTHER_BROAD[kind] === name)
      .map((kind) => RENTMAN_OTHER[kind]),
  ],
  resolve: (input) => resolveBroad(name, input),
});

/** The four broad actions a Rentman row had, and the ones each became. */
export const RENTMAN_SPLITS: readonly IntegrationSplit[] = [
  broadSplit("read"),
  broadSplit("change"),
  broadSplit("remove"),
  {
    name: "report",
    was: { descriptions: [WAS.report], effect: "sends" },
    covers: [RENTMAN_REPORT_TOOL],
    resolve: (input) => ({ action: RENTMAN_REPORT_TOOL, input }),
  },
];

/**
 * Where a Rentman action's checked call goes: the saved tool its `resource`
 * names (feedback's own tool for feedback) and the arguments that tool takes,
 * which are the input without its `resource`, or why it goes nowhere.
 */
export function rentmanRoute(
  server: { tools: readonly McpSavedTool[] },
  action: string,
  input: unknown,
): { tool: McpSavedTool; arguments: Record<string, unknown> } | { refusal: string } {
  const { resource, ...rest } = (input ?? {}) as Record<string, unknown>;
  const report = action === RENTMAN_REPORT_TOOL;
  const wanted = report ? RENTMAN_REPORT_TOOL : resource;
  const tool = server.tools.find((entry) => entry.tool === wanted);
  if (!tool || (!report && tool.tool === RENTMAN_REPORT_TOOL))
    // i18n-exempt: words served to the crew, which stay English
    return { refusal: `Rentman no longer lists ${String(wanted)}. Nothing ran.` };
  return { tool, arguments: report ? ((input ?? {}) as Record<string, unknown>) : rest };
}
