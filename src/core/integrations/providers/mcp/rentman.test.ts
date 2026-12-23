import { readFileSync } from "node:fs";
import { join } from "node:path";
import { integrationGroups } from "@shared/integrations";
import {
  isRentmanAddress,
  RENTMAN_MCP_ADDRESS,
  RENTMAN_NAME,
  showsRentmanChip,
} from "@shared/rentman";
import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { serveRentman } from "../../../../../tests/helpers/rentmanStandIn";
import { RENTMAN_TOOLS } from "../../../../../tests/helpers/rentmanTools";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { atUtilityQos } from "../../../utilityQos";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import { mcpIntegration } from "./mcpIntegration";
import { RENTMAN_REPORT_TOOL, rentmanActions, rentmanRoute } from "./rentman";
import type { McpSavedTool } from "./store";

/**
 * Built-in Rentman connector (docs/integrations.md, "Rentman"; the approved plan
 * INA-426, part rentman-actions): the action table over every tool and verb
 * Rentman lists, and the row against a stand-in Rentman behind the MCP browser
 * sign-in.
 */

vi.setConfig({ testTimeout: 10_000 });

vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const REASON = "Look up the festival project for the crew sheet.";
const closing: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

/** A tool as Rentman declares it: the verbs it takes and the arguments every resource shares. */
function savedTool(tool: string): McpSavedTool {
  const verbs = RENTMAN_TOOLS[tool];
  const properties: Record<string, unknown> = verbs
    ? {
        reason: { type: "string" },
        action: { type: "string", enum: verbs },
        id: { type: "number" },
        ...(verbs.some(
          (verb) => verb === "create" || verb === "update" || verb.startsWith("create_:"),
        )
          ? { data: { type: "object" } }
          : {}),
        limit: { type: "number" },
        next_page_url: { type: "string" },
        sort: { type: "string" },
        fields: { type: "string" },
        filter: { type: "object" },
        expand: { type: "string" },
      }
    : { requested_capability: { type: "string" } };
  // Each resource words its own notes, as Rentman's tools do: its expandable fields, and its
  // named operations with the fields they take.
  if (verbs) {
    properties.expand = { type: "string", description: `Expandable fields for ${tool}: creator.` };
    properties.id = { type: "number", description: `Item ID of a ${tool} record.` };
  }
  const operations = (verbs ?? [])
    .filter((verb) => verb.startsWith("create_:"))
    .map(
      (verb) =>
        `  ${verb} (requires id) \u2014 data: ${tool} field of ${verb} (string)${
          verb === "create_:setStatus" ? `; ${LONG_FIELDS}` : ""
        }`,
    );
  return {
    tool,
    action: tool,
    readOnly: false,
    description: `Work with ${tool}.\n\nActions:\n  describe\n  list\n${operations.join("\n")}`,
    schema: { type: "object", properties },
  };
}

/** A named operation with more fields than fit in 400 characters, whose last field must reach the crew. */
const LONG_FIELDS = Array.from({ length: 30 }, (_, i) => `field_${i} (string)`).join("; ");

/**
 * The 186 actions of the approved plan (INA-426), by record type: what Settings
 * and the crew are to see, typed here and never read from the binding's table.
 */
const words = (text: string) => text.trim().split(/\s+/);
const READS = words(`
  accessories actualcontent alternatives appointmentcrew appointments contactpersons contacts
  contracts costs crew crewavailability crewrates defaultfunctions equipment
  equipmentassignedserials equipmentsetscontent extrainputfields factorgroups factors file_folders
  files folders invitations invoicelines invoices leavemutation leaverequest leavetypes ledgercodes
  payments projectcrew projectequipment projectequipmentgroup projectfunctiongroups
  projectfunctions projectrequestequipment projectrequests projects projectstatuses
  projecttemplates projecttimes projecttypes projectvehicles purchaseordercosts
  purchaseorderglobalcosts purchaseorders quotes ratefactors rates receivednotes repairs
  serialnumbers statuses stocklocations stockmovements subprojects subrentalequipment
  subrentalequipmentgroup subrentals subtasks suppliers taskassignments tasks taskstatuses
  taxclasses taxschemas timeregistration timeregistrationactivities vehicles warehousestatuses`);
const CREATES = words(`
  accessories alternatives appointmentcrew appointments contactpersons contacts costs
  crewavailability crewrates equipment equipmentsetscontent folders leavemutation leaverequest
  payments projectequipmentgroup projectfunctiongroups projectfunctions projectrequestequipment
  projectrequests projects projecttimes rates receivednotes serialnumbers stockmovements
  subprojects subtasks suppliers taskassignments tasks taskstatuses timeregistration vehicles`);
const UPDATES = words(`
  accessories alternatives appointmentcrew appointments contactpersons contacts costs
  crewavailability equipment equipmentsetscontent folders leaverequest payments projectequipment
  projectequipmentgroup projectfunctions projectrequestequipment projectrequests projects rates
  receivednotes serialnumbers stockmovements subprojects subtasks suppliers taskassignments tasks
  taskstatuses timeregistration vehicles`);
const DELETES = words(`
  accessories alternatives appointmentcrew appointments contactpersons contacts costs
  crewavailability crewrates equipmentsetscontent projectequipment projectequipmentgroup
  projectrequestequipment projectrequests projecttimes serialnumbers stockmovements subtasks
  suppliers taskassignments tasks taskstatuses timeregistration vehicles`);
/** The pairs whose action is named for what it does, as the plan names them. */
const LOOKUPS: Record<string, string> = {
  "workspace get_:getInfo": "read_workspace",
  "equipment create_:getAvailability": "read_equipment_availability",
  "projecttimes get_:getConnectedItems": "read_projecttime_items",
};
const OPERATIONS: Record<string, string> = {
  "crew create_:addCustomRate": "add_crew_custom_rate",
  "crew create_:setDefaultRate": "set_crew_default_rate",
  "projectequipment create_:addToCombination": "add_equipment_to_combination",
  "projectequipment create_:changeTimes": "change_projectequipment_times",
  "projectequipmentgroup create_:addEquipment": "add_equipment_to_group",
  "projectfunctions create_:changeTimes": "change_projectfunction_times",
  "projects create_:createFromTemplate": "create_project_from_template",
  "projects create_:setClient": "set_project_client",
  "projects create_:setLocation": "set_project_location",
  "projects create_:setType": "set_project_type",
  "projects create_:setStatus": "set_project_status",
  "projects create_:cancel": "cancel_project",
  "projects create_:reserveEquipment": "reserve_project_equipment",
  "projects create_:addFunctionFromDefault": "add_function_from_default",
  "rates create_:archive": "archive_rate",
  "rates create_:unarchive": "unarchive_rate",
  "subprojects create_:setStatus": "set_subproject_status",
  "subprojects create_:setLocation": "set_subproject_location",
  "subprojects create_:putInPlanning": "put_subproject_in_planning",
  "subprojects create_:takeOutOfPlanning": "take_subproject_out_of_planning",
  "subprojects create_:setInFinancial": "set_subproject_in_financial",
  "subprojects create_:cancel": "cancel_subproject",
};

const under = (kind: string, records: string[]) => records.map((record) => `${kind}_${record}`);
const READ_ACTIONS = [
  ...under("read", READS),
  "read_workspace",
  "read_equipment_availability",
  "read_projecttime_items",
  "describe_record",
];
const CHANGE_ACTIONS = [
  ...under("create", CREATES),
  ...under("update", UPDATES),
  ...Object.values(OPERATIONS),
];
const DELETE_ACTIONS = under("delete", DELETES);
const ALL_ACTIONS = [...READ_ACTIONS, ...CHANGE_ACTIONS, ...DELETE_ACTIONS, RENTMAN_REPORT_TOOL];

/** Every tool and verb Rentman lists, as one pair each. */
const PAIRS = Object.entries(RENTMAN_TOOLS).flatMap(([resource, verbs]) =>
  verbs.map((action) => ({ resource, action })),
);

/** The action a pair files under, worked out from its spelling and not from the binding's table. */
function expectedAction({ resource, action }: { resource: string; action: string }): string {
  const named = LOOKUPS[`${resource} ${action}`] ?? OPERATIONS[`${resource} ${action}`];
  if (named) return named;
  if (action === "describe") return "describe_record";
  if (action === "get" || action === "list") return `read_${resource}`;
  // A rate is created and updated through named operations that do just that.
  const plain = action.replace(/^create_:(create|update)$/, "$1");
  if (["create", "update", "delete"].includes(plain)) return `${plain}_${resource}`;
  const [, verb, part] = /^(list|create)_([a-z_]+)$/.exec(plain) ?? [];
  return `${verb === "list" ? "read" : verb}_${part}`;
}

/** Every tool Rentman lists, as a saved row keeps them, with more verbs or tools when a test adds some. */
const allTools = (...more: McpSavedTool[]) => [
  ...Object.keys(RENTMAN_TOOLS).map((tool) => savedTool(tool)),
  savedTool(RENTMAN_REPORT_TOOL),
  ...more,
];
const specsOf = (tools: McpSavedTool[]) =>
  Object.fromEntries(rentmanActions(tools).map((spec) => [spec.name, spec]));

describe("Rentman's named actions", () => {
  it("shows the plan's 186 actions in its groups, deletes and feedback off, and none before the tools are known", () => {
    expect(rentmanActions([])).toEqual([]);
    const specs = rentmanActions(allTools());
    expect(specs.map((spec) => spec.name)).toEqual(ALL_ACTIONS);
    expect(specs).toHaveLength(186);
    const groups = integrationGroups(specs).map(({ id, actions }) => [id, actions.length]);
    expect(groups).toEqual([
      ["read", 74],
      ["create", 34],
      ["update", 31],
      ["project_operations", 22],
      ["delete", 24],
      ["report", 1],
    ]);
    for (const spec of specs) {
      const off = DELETE_ACTIONS.includes(spec.name) || spec.name === RENTMAN_REPORT_TOOL;
      expect([spec.effect, spec.startsOff === true, spec.noLasting === true], spec.name).toEqual([
        READ_ACTIONS.includes(spec.name)
          ? "reads"
          : spec.name === RENTMAN_REPORT_TOOL
            ? "sends"
            : "changes",
        off,
        off,
      ]);
    }
  });

  it("files each of the 438 pairs Rentman lists under exactly one action, by the record type it touches", () => {
    expect(PAIRS).toHaveLength(438);
    const specs = rentmanActions(allTools());
    for (const pair of PAIRS) {
      const taking = specs
        .filter((spec) => spec.name !== RENTMAN_REPORT_TOOL && spec.input.safeParse(pair).success)
        .map((spec) => spec.name);
      expect(taking, `${pair.resource} ${pair.action}`).toEqual([expectedAction(pair)]);
    }
  });

  it("needs read_costs for a project's costs, and says so when read_projects is called with them", () => {
    const specs = specsOf(allTools());
    const costs = { resource: "projects", action: "list_costs", id: 4 };
    expect(specs.read_costs?.input.safeParse(costs).success).toBe(true);
    const refused = specs.read_projects?.input.safeParse(costs);
    expect(refused?.success).toBe(false);
    expect(refused?.error?.message).toContain("It is read_costs's");
  });

  it("fills in the resource and verb when one call fits, and asks which when several do", () => {
    const specs = specsOf(allTools());
    expect(specs.set_project_status?.input.parse({ id: 4, data: { status: 2 } })).toEqual({
      resource: "projects",
      action: "create_:setStatus",
      id: 4,
      data: { status: 2 },
    });
    expect(specs.read_costs?.input.parse({ resource: "projects", id: 4 })).toEqual({
      resource: "projects",
      action: "list_costs",
      id: 4,
    });
    const unclear = specs.read_costs?.input.safeParse({ resource: "costs" });
    expect(unclear?.success).toBe(false);
    expect(unclear?.error?.message).toContain("costs get; costs list. Nothing ran.");
  });

  it("asks for resource and action only where they choose, and names each argument in words that hold for every call", () => {
    const specs = specsOf(allTools());
    const schemaOf = (name: string) =>
      specs[name]?.schema as {
        properties: Record<string, { enum?: string[]; description?: string }>;
        required?: string[];
      };
    const keys = (name: string) => Object.keys(schemaOf(name).properties).sort();
    expect(keys("set_project_status")).toEqual(["data", "id"]);
    expect(keys("delete_costs")).toEqual(["id"]);
    expect(schemaOf("delete_costs").required).toEqual(["id"]);
    expect(keys("describe_record")).toEqual(["resource"]);
    expect(schemaOf("describe_record").properties.resource?.enum).toHaveLength(71);
    expect(schemaOf("read_costs").required).toEqual(["resource", "action"]);
    expect(schemaOf("read_costs").properties.resource?.enum).toEqual(["costs", "projects"]);
    expect(schemaOf("read_costs").properties.action?.enum).toEqual(["get", "list", "list_costs"]);
    // costs and projects word expand their own way, so neither's words are shown for both.
    expect(schemaOf("read_costs").properties.expand?.description).not.toContain("creator");
    expect(schemaOf("update_costs").properties.id?.description).toBe("Item ID of a costs record.");
    // The fields a named operation takes are nowhere but in Rentman's own line for it.
    expect(specs.set_project_status?.offers).toContain("field_29 (string)");
    expect(specs.set_project_status?.offers).not.toContain("create_:setClient");
  });

  it("holds a call Rentman adds later apart: a read reads, a change asks for itself, a delete or a tool that hides its verbs starts off", () => {
    const added = (tool: string, ...verbs: string[]): McpSavedTool => ({
      ...savedTool("costs"),
      tool,
      schema: { type: "object", properties: { action: { type: "string", enum: verbs } } },
    });
    const projects = added("projects", "list", "create_:archiveEverything", "create_:removeCrew");
    const tools = [
      ...allTools().filter((tool) => tool.tool !== "projects"),
      projects,
      added("shifts", "list", "list_newthing", "delete"),
      { ...added("hidden"), schema: { properties: { action: { type: "string" } } } },
    ];
    const specs = specsOf(tools);
    const takes = (name: string, input: unknown) => specs[name]?.input.safeParse(input).success;
    expect(specs.other_read).toMatchObject({ effect: "reads" });
    expect(takes("other_read", { resource: "shifts", action: "list" })).toBe(true);
    expect(takes("other_read", { resource: "shifts", action: "list_newthing" })).toBe(false);
    expect(specs.other_change).toMatchObject({ effect: "changes" });
    expect(specs.other_change?.startsOff).toBeUndefined();
    expect(takes("other_change", { resource: "shifts", action: "list_newthing" })).toBe(true);
    const archive = { resource: "projects", action: "create_:archiveEverything" };
    expect(takes("other_change", archive)).toBe(true);
    expect(specs.other_change?.scope?.(archive).key).not.toBe(
      specs.other_change?.scope?.({ resource: "shifts", action: "list_newthing" }).key,
    );
    expect(specs.other_delete).toMatchObject({ startsOff: true, noLasting: true });
    for (const input of [
      { resource: "projects", action: "create_:removeCrew" },
      { resource: "shifts", action: "delete" },
      { resource: "hidden", action: "list" },
    ])
      expect(takes("other_delete", input), JSON.stringify(input)).toBe(true);
    // None of the three takes a call that has an action of its own.
    for (const name of ["other_read", "other_change", "other_delete"])
      expect(takes(name, { resource: "projects", action: "list" }), name).toBe(false);
    expect(specsOf(allTools())).not.toHaveProperty("other_change");
  });

  it.each([
    ["read_costs", "subprojects", "list_costs"],
    ["read_suppliers", "purchaseorders", "list_suppliers"],
    ["read_costs", "shifts", "list_costs"],
    ["describe_record", "shifts", "describe"],
  ])("files a read Rentman adds later under %s when it is %s %s", (name, resource, action) => {
    const added: McpSavedTool = {
      ...savedTool("costs"),
      tool: resource,
      schema: { type: "object", properties: { action: { type: "string", enum: [action] } } },
    };
    const specs = specsOf([...allTools().filter((tool) => tool.tool !== resource), added]);
    // Feedback takes no resource, so its input accepts any words.
    const takers = Object.values(specs).filter(
      (spec) =>
        spec.name !== RENTMAN_REPORT_TOOL && spec.input.safeParse({ resource, action }).success,
    );
    expect(takers.map((spec) => spec.name)).toEqual([name]);
  });

  it("leaves out the actions whose calls Rentman does not list", () => {
    const only = { ...savedTool("costs"), schema: { properties: { action: { enum: ["list"] } } } };
    expect(rentmanActions([only]).map((spec) => spec.name)).toEqual(["read_costs"]);
  });

  it("sends a call to the tool its resource names without the resource, and refuses one Rentman no longer lists", () => {
    const server = { tools: [savedTool("projects"), savedTool(RENTMAN_REPORT_TOOL)] };
    expect(
      rentmanRoute(server, "read_projects", { resource: "projects", action: "list", limit: 5 }),
    ).toEqual({ tool: server.tools[0], arguments: { action: "list", limit: 5 } });
    expect(rentmanRoute(server, RENTMAN_REPORT_TOOL, { requested_capability: "x" })).toEqual({
      tool: server.tools[1],
      arguments: { requested_capability: "x" },
    });
    for (const resource of ["nope", RENTMAN_REPORT_TOOL])
      expect(rentmanRoute(server, "read_costs", { resource, action: "list" })).toHaveProperty(
        "refusal",
      );
  });

  it("recognizes Rentman's address regardless of case or trailing slash, and rejects lookalikes", () => {
    expect(isRentmanAddress(RENTMAN_MCP_ADDRESS)).toBe(true);
    expect(isRentmanAddress("HTTPS://MCP.RENTMAN.NET/mcp/")).toBe(true);
    expect(isRentmanAddress("https://mcp.rentman.net.example/mcp")).toBe(false);
    expect(isRentmanAddress("https://mcp.rentman.net/mcp?x=1")).toBe(false);
    expect(isRentmanAddress("http://mcp.rentman.net/mcp")).toBe(false);
  });

  it("offers the chip on a home and on a view whose home lists the change, and hides it once connected", () => {
    expect(showsRentmanChip({ role: "home" }, [])).toBe(true);
    expect(showsRentmanChip({ role: "view", rentmanConnector: true }, [])).toBe(true);
    expect(showsRentmanChip({ role: "view" }, [])).toBe(false);
    expect(showsRentmanChip(null, [])).toBe(false);
    expect(showsRentmanChip({ role: "home" }, [{ kind: "mcp", runs: RENTMAN_MCP_ADDRESS }])).toBe(
      false,
    );
  });
});

async function rentmanWorld(root = scratchDir("mcp-rentman-")) {
  const secrets = integrationKeys();
  const rentman = await serveRentman();
  const kept = new Map<string, IntegrationAsk>();
  const allowances = new Map<string, IntegrationAllowance[]>();
  const open = async () => {
    let browsed: Promise<string> | undefined;
    const binding = mcpIntegration({
      root,
      env: () => hostEnv(),
      belowUi: (file, args) => atUtilityQos(file, args),
      cwd: () => root,
      version: "0.0.0-test",
      changed: () => {},
      keys: secrets.keys,
      open: async (page) => {
        browsed = rentman.browse(page);
      },
      rentmanReach: rentman.url,
    });
    const service = new IntegrationsService({
      bindings: [binding],
      store: new IntegrationSettingsStore(root),
      asks: {
        keep: (_taskId, ask) => {
          kept.set(ask.id, ask);
        },
        present: () => {},
        take: (_taskId, id) => {
          const ask = kept.get(id);
          if (!ask || ask.sentAt !== undefined) return { refused: "already taken or absent" };
          ask.sentAt = Date.now();
          return { ask };
        },
        record: () => {},
        allow: (taskId, allowance) => {
          allowances.set(taskId, [...(allowances.get(taskId) ?? []), allowance]);
        },
        allowances: (taskId) => allowances.get(taskId) ?? [],
      },
    });
    closing.push(() => service.dispose());
    return { service, browsed: () => browsed };
  };
  closing.push(() => rentman.close());
  const first = await open();
  return {
    root,
    rentman,
    kept,
    ...first,
    reopen: open,
    add: async () => {
      const added = await first.service.add(
        "mcp",
        { name: RENTMAN_NAME, runs: RENTMAN_MCP_ADDRESS },
        true,
      );
      await first.browsed();
      return added;
    },
    call: (service: IntegrationsService, action: string, input: Record<string, unknown>) =>
      service.call({ kind: "task", taskId: "task-1" }, RENTMAN_NAME, action, input, REASON),
  };
}

/** The words the four broad actions shipped with, which the yeses a person gave them hold. */
const SHIPPED = {
  read: "Read from Rentman: call one of its resources with a read verb as action (list, get, describe, list_<part> such as list_files, or a lookup such as get_:getInfo or create_:getAvailability). The schema lists the other arguments (id, fields, filter, expand, limit, sort, next_page_url); list needs fields. describe returns the record fields create and update take, and the fields expand accepts.",
  change:
    "Change something in Rentman: call one of its resources with create, update or a named operation as action (create_:setStatus, create_:cancel, create_:reserveEquipment, create_:createFromTemplate). The schema lists the other arguments; data holds the record's fields: describe returns them for create and update, and a named operation's own are in its line in offers. One yes covers one resource.",
};

function rowOf(service: IntegrationsService) {
  const row = service.view().integrations.find((entry) => entry.name === RENTMAN_NAME);
  if (!row) throw new Error("Rentman row missing");
  return row;
}
const ruleOf = (service: IntegrationsService, action: string) =>
  rowOf(service).actions.find((entry) => entry.name === action)?.rule;

describe("Rentman row against a stand-in Rentman", () => {
  it("connects with the 186 actions in place of the tools, refuses a delete and feedback while off, and fences a read as outside data", async () => {
    const world = await rentmanWorld();
    await world.add();
    const row = rowOf(world.service);
    expect(row.runs).toBe(RENTMAN_MCP_ADDRESS);
    expect(row.actions.map((action) => action.name)).toEqual(ALL_ACTIONS);
    expect(row.actions.filter((action) => action.rule === "never").map((a) => a.name)).toEqual([
      ...DELETE_ACTIONS,
      RENTMAN_REPORT_TOOL,
    ]);
    expect(row.actions.filter((action) => action.rule === "allow")).toEqual([]);

    const refusedDelete = await world.call(world.service, "delete_costs", { id: 1 });
    expect(refusedDelete.refused).toBe("refused");
    const refusedReport = await world.call(world.service, RENTMAN_REPORT_TOOL, {
      requested_capability: "x",
    });
    expect(refusedReport.refused).toBe("refused");
    expect(world.rentman.notes.tools).toEqual([]);

    world.service.setRule(row.id, "read_projects", true);
    const read = await world.call(world.service, "read_projects", { action: "list" });
    expect(read.refused).toBeUndefined();
    expect(read.text).toMatch(
      /\[\[mcp-data fence=([a-f0-9]+)[^\]]*\]\][\s\S]*P-2041 Festival main stage[\s\S]*\[\[\/mcp-data fence=\1\]\]/,
    );
    expect(world.rentman.notes.tools).toEqual([
      { tool: "projects", arguments: { action: "list" } },
    ]);
  });

  it("reads a project's costs only under read_costs's own rule, whichever name the call uses", async () => {
    const world = await rentmanWorld();
    await world.add();
    const row = rowOf(world.service);
    world.service.setRule(row.id, "read_projects", true);
    const costs = { resource: "projects", action: "list_costs", id: 1 };
    const wrong = await world.call(world.service, "read_projects", costs);
    expect(wrong.refused).toBe("invalid");
    for (const name of ["read_costs", "read"]) {
      world.kept.clear();
      expect((await world.call(world.service, name, costs)).text, name).toContain("asks");
      expect([...world.kept.values()].map((ask) => ask.action)).toEqual(["read_costs"]);
    }
    expect(world.rentman.notes.tools).toEqual([]);
    world.service.setRule(row.id, "read_costs", true);
    const read = await world.call(world.service, "read_costs", costs);
    expect(read.text).toContain("Costs of P-2041");
  });

  it("refuses a new way to list costs that Rentman adds later while read_costs is off, whatever other_read allows", async () => {
    const world = await rentmanWorld();
    world.rentman.notes.added = { subprojects: ["list_costs"], shifts: ["list"] };
    await world.add();
    const row = rowOf(world.service);
    world.service.setRule(row.id, "other_read", true);
    world.service.configure(row.id, { actions: { read_costs: false } });
    const costs = { resource: "subprojects", action: "list_costs", id: 1 };
    for (const name of ["read_costs", "read"])
      expect((await world.call(world.service, name, costs)).refused, name).toBe("refused");
    expect((await world.call(world.service, "other_read", costs)).refused).toBe("invalid");
    expect(world.rentman.notes.tools).toEqual([]);
    const shifts = await world.call(world.service, "other_read", {
      resource: "shifts",
      action: "list",
    });
    expect(shifts.text).toContain("Done: shifts list.");
  });

  it("keeps the sign-in of a row saved with four actions, carries its Always allowed read to every read, and starts every change by asking", async () => {
    const world = await rentmanWorld();
    await world.add();
    const store = new IntegrationSettingsStore(world.root);
    const ref = store.connections()[rowOf(world.service).id]?.ref;
    if (!ref) throw new Error("connection reference missing");
    // What the person's choices on the four actions left in the saved files.
    store.writeApprovals({
      ...store.approvals(),
      [ref]: {
        read: JSON.stringify([SHIPPED.read, "reads"]),
        change: JSON.stringify([SHIPPED.change, "changes"]),
      },
    });
    const signInsBefore = readFileSync(join(world.root, "mcp-sign-ins.json"), "utf8");

    const { service } = await world.reopen();
    const after = rowOf(service);
    expect([after.signIn, after.health]).toEqual([true, "ok"]);
    const at = (rule: string) => after.actions.filter((a) => a.rule === rule).map((a) => a.name);
    expect(at("allow")).toEqual(READ_ACTIONS);
    expect(at("ask")).toEqual(CHANGE_ACTIONS);
    expect(at("never")).toEqual([...DELETE_ACTIONS, RENTMAN_REPORT_TOOL]);
    expect(readFileSync(join(world.root, "mcp-sign-ins.json"), "utf8")).toBe(signInsBefore);
    const read = await world.call(service, "read_invoices", {
      resource: "invoices",
      action: "list",
    });
    expect(read.text).toContain("Done: invoices list.");
  });

  it("ends the per-tool yeses of a row saved at Rentman's address before it had actions of its own", async () => {
    const world = await rentmanWorld();
    await world.add();
    const store = new IntegrationSettingsStore(world.root);
    const ref = store.connections()[rowOf(world.service).id]?.ref;
    if (!ref) throw new Error("connection reference missing");
    store.writeApprovals({
      ...store.approvals(),
      [ref]: { contacts: JSON.stringify(["Work with Rentman contacts.", "changes"]) },
    });
    const { service } = await world.reopen();
    expect(rowOf(service).actions.filter((action) => action.rule === "allow")).toEqual([]);
    expect(store.approvals()[ref]?.contacts).toBeUndefined();
  });

  it("takes read, change, remove and report as old names for the one action each call means, under that action's rule", async () => {
    const world = await rentmanWorld();
    await world.add();
    const row = rowOf(world.service);
    world.service.setRule(row.id, "read_contacts", true);
    const read = await world.call(world.service, "read", { resource: "contacts", action: "list" });
    expect(read.text).toContain("C-17 Acme Rental BV");

    const status = { resource: "projects", action: "create_:setStatus", id: 4 };
    expect((await world.call(world.service, "change", status)).text).toContain("asks");
    const [ask] = [...world.kept.values()];
    if (!ask) throw new Error("no ask kept");
    expect([ask.action, JSON.parse(ask.input)]).toEqual(["set_project_status", status]);
    expect((await world.service.sendAsk("task-1", ask.id, "once")).ok).toBe(true);
    expect(world.rentman.notes.tools.at(-1)).toEqual({
      tool: "projects",
      arguments: { action: "create_:setStatus", id: 4 },
    });

    const sent = world.rentman.notes.tools.length;
    const gone = { resource: "costs", action: "delete", id: 1 };
    expect((await world.call(world.service, "remove", gone)).refused).toBe("refused");
    const feedback = { requested_capability: "Export crew hours." };
    expect((await world.call(world.service, "report", feedback)).refused).toBe("refused");
    world.service.configure(row.id, {
      actions: { delete_costs: true, [RENTMAN_REPORT_TOOL]: true },
    });
    for (const [name, input, action] of [
      ["remove", gone, "delete_costs"],
      ["report", feedback, RENTMAN_REPORT_TOOL],
    ] as const) {
      world.kept.clear();
      await world.call(world.service, name, input);
      expect([...world.kept.values()].map((entry) => entry.action)).toEqual([action]);
    }
    expect(world.rentman.notes.tools).toHaveLength(sent);
  });

  it("refuses a call sent under the wrong name, old or new, before anything reaches Rentman or asks", async () => {
    const world = await rentmanWorld();
    await world.add();
    for (const [action, input, says] of [
      ["read", { resource: "costs", action: "delete", id: 1 }, "call delete_costs"],
      ["read", { resource: "projects", action: "list_newthing" }, "call other_change"],
      ["change", { resource: "projects", action: "list" }, "call read_projects"],
      ["change", { resource: "nope", action: "update" }, "other_change"],
      ["change", { resource: "projects" }, "resource and action"],
      ["update_costs", { resource: "costs", action: "delete", id: 1 }, "delete_costs"],
      ["set_project_status", { resource: "subprojects", id: 1 }, "projects create_:setStatus"],
    ] as const) {
      const answer = await world.call(world.service, action, input);
      expect(answer.refused, JSON.stringify(input)).toBe("invalid");
      expect(answer.text, JSON.stringify(input)).toContain(says);
    }
    expect(world.rentman.notes.tools).toEqual([]);
    expect(world.kept.size).toBe(0);
  });

  it("keeps an Always allowed change to its own action", async () => {
    const world = await rentmanWorld();
    await world.add();
    await world.call(world.service, "set_project_status", { id: 4 });
    const [ask] = [...world.kept.values()];
    if (!ask) throw new Error("no ask kept");
    expect((await world.service.sendAsk("task-1", ask.id, "always")).ok).toBe(true);
    const again = await world.call(world.service, "set_project_status", { id: 5 });
    expect(again.text).toContain("Done: projects create_:setStatus.");
    const other = await world.call(world.service, "set_project_client", { id: 5 });
    expect(other.text).toContain("asks");
    expect(world.rentman.notes.tools).toHaveLength(2);
  });

  it("asks for a change Rentman adds later even after a lasting yes to the one before, and turns its new deletes off again", async () => {
    const world = await rentmanWorld();
    world.rentman.notes.added = { projects: ["create_:archiveOld", "delete"] };
    await world.add();
    const row = rowOf(world.service);
    const tokenOf = (name: string) =>
      rowOf(world.service).actions.find((action) => action.name === name)?.tool;
    const archive = { resource: "projects", action: "create_:archiveOld", id: 1 };
    expect(ruleOf(world.service, "other_change")).toBe("ask");
    expect(ruleOf(world.service, "other_delete")).toBe("never");
    expect((await world.call(world.service, "change", archive)).text).toContain("asks");
    world.service.setRule(row.id, "other_change", true, tokenOf("other_change"));
    expect((await world.call(world.service, "other_change", archive)).text).toContain("Done");
    world.service.configure(row.id, {
      actions: { other_delete: true },
      actionTools: { other_delete: tokenOf("other_delete") as string },
    });
    expect(ruleOf(world.service, "other_delete")).toBe("ask");

    world.rentman.notes.added = {
      projects: ["create_:archiveOld", "create_:mergeAll", "delete", "delete_all"],
    };
    await world.service.check(row.id);
    expect(ruleOf(world.service, "other_change")).toBe("ask");
    expect(ruleOf(world.service, "other_delete")).toBe("never");
    const merge = { resource: "projects", action: "create_:mergeAll", id: 1 };
    expect((await world.call(world.service, "other_change", merge)).text).toContain("asks");
    const wipe = { resource: "projects", action: "delete_all" };
    expect((await world.call(world.service, "other_delete", wipe)).refused).toBe("refused");
    expect(world.rentman.notes.tools).toHaveLength(1);
  });

  it("asks on every delete and feedback once switched on, offers no lasting or task yes, and reaches the right Rentman tool", async () => {
    const world = await rentmanWorld();
    await world.add();
    const row = rowOf(world.service);
    expect(() => world.service.setRule(row.id, "delete_contacts", true)).toThrow(
      /asks on every call/,
    );
    expect(() => world.service.setRule(row.id, RENTMAN_REPORT_TOOL, true)).toThrow(
      /asks on every call/,
    );
    world.service.configure(row.id, {
      actions: { delete_contacts: true, [RENTMAN_REPORT_TOOL]: true },
    });

    const report = { requested_capability: "Export crew hours." };
    for (const [action, input, sent] of [
      ["delete_contacts", { id: 1 }, { tool: "contacts", arguments: { action: "delete", id: 1 } }],
      [RENTMAN_REPORT_TOOL, report, { tool: RENTMAN_REPORT_TOOL, arguments: report }],
    ] as const) {
      for (const choice of ["always", "task"] as const) {
        world.kept.clear();
        await world.call(world.service, action, input);
        const [lasting] = [...world.kept.values()];
        if (!lasting) throw new Error(`no ask kept for ${action}`);
        expect(lasting.always, action).toBe("none");
        expect((await world.service.sendAsk("task-1", lasting.id, choice)).ok, action).toBe(false);
      }
      world.kept.clear();
      await world.call(world.service, action, input);
      const [ask] = [...world.kept.values()];
      if (!ask) throw new Error(`no ask kept for ${action}`);
      expect(await world.service.sendAsk("task-1", ask.id, "once"), action).toMatchObject({
        ok: true,
      });
      expect(world.rentman.notes.tools.at(-1), action).toEqual(sent);
      world.kept.clear();
      await world.call(world.service, action, input);
      expect(world.kept.size, `${action} asks again`).toBe(1);
    }
  });
});
