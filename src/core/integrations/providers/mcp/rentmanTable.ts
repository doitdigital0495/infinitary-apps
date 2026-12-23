/**
 * Every call Rentman's MCP server took when this table was written, and the one
 * action each belongs to (docs/integrations.md, "Rentman"). A call is a pair: a
 * resource, which is one of Rentman's tools, and a verb, its `action` argument.
 */

/** What an action does, which decides its effect, its group and how it starts. */
export type RentmanKind = "read" | "create" | "update" | "project" | "delete";

/** One call Rentman takes: the tool it goes to and the verb it is sent with. */
export type RentmanPair = { resource: string; verb: string };

/** The verbs each resource takes besides `describe`, `get` and `list`, which every one but `workspace` takes. */
// i18n-exempt: Rentman's own verbs, sent and compared, never shown
const VERBS: Readonly<Record<string, string>> = {
  accessories: "update delete",
  actualcontent: "",
  alternatives: "update delete",
  appointmentcrew: "update delete",
  appointments: "create create_appointmentcrew list_appointmentcrew update delete",
  contactpersons: "create_tasks list_file_folders list_files list_tasks update delete",
  contacts:
    "create create_contactpersons create_tasks list_contactpersons list_file_folders list_files list_tasks update delete",
  contracts: "create_tasks list_files list_invoicelines list_tasks",
  costs: "update delete",
  crew: "create_:addCustomRate create_:setDefaultRate create_crewavailability create_crewrates create_tasks list_appointments list_crewavailability list_crewrates list_file_folders list_files list_invitations list_tasks",
  crewavailability: "update delete",
  crewrates: "delete",
  defaultfunctions: "",
  equipment:
    "create_:getAvailability create create_accessories create_alternatives create_equipmentsetscontent create_serialnumbers create_stockmovements create_suppliers create_tasks list_accessories list_alternatives list_equipmentsetscontent list_file_folders list_files list_repairs list_serialnumbers list_stockmovements list_suppliers list_tasks update",
  equipmentassignedserials: "",
  equipmentsetscontent: "update delete",
  extrainputfields: "",
  factorgroups: "list_factors",
  factors: "",
  file_folders: "",
  files: "",
  folders: "create update",
  invitations: "",
  invoicelines: "",
  invoices: "create_payments create_tasks list_files list_invoicelines list_payments list_tasks",
  leavemutation: "create",
  leaverequest: "create create_timeregistration list_timeregistration update",
  leavetypes: "",
  ledgercodes: "",
  payments: "update",
  projectcrew: "",
  projectequipment: "create_:addToCombination create_:changeTimes update delete",
  projectequipmentgroup: "create_:addEquipment list_projectequipment update delete",
  projectfunctiongroups: "list_projectfunctions",
  projectfunctions: "create_:changeTimes list_projectcrew list_projectvehicles update",
  projectrequestequipment: "update delete",
  projectrequests:
    "create create_projectrequestequipment list_projectrequestequipment update delete",
  projects:
    "create_:addFunctionFromDefault create_:cancel create_:createFromTemplate create_:reserveEquipment create_:setClient create_:setLocation create_:setStatus create_:setType create create_costs create_projectequipmentgroup create_projectfunctiongroups create_projectfunctions create_projecttimes create_subprojects create_tasks list_contracts list_costs list_file_folders list_files list_projectcrew list_projectequipment list_projectequipmentgroup list_projectfunctiongroups list_projectfunctions list_projecttimes list_projectvehicles list_quotes list_subprojects list_tasks update",
  projectstatuses: "",
  projecttemplates: "",
  projecttimes: "get_:getConnectedItems delete",
  projecttypes: "",
  projectvehicles: "",
  purchaseordercosts: "",
  purchaseorderglobalcosts: "",
  purchaseorders:
    "create_tasks list_file_folders list_files list_invoicelines list_purchaseordercosts list_purchaseorderglobalcosts list_tasks",
  quotes: "create_tasks list_files list_invoicelines list_tasks",
  ratefactors: "",
  rates: "create_:archive create_:create create_:unarchive create_:update list_ratefactors",
  receivednotes: "create list_files update",
  repairs: "create_tasks list_file_folders list_files list_tasks",
  serialnumbers:
    "create_tasks list_actualcontent list_equipmentassignedserials list_file_folders list_files list_tasks update delete",
  statuses: "",
  stocklocations: "create_vehicles list_vehicles",
  stockmovements: "update delete",
  subprojects:
    "create_:cancel create_:putInPlanning create_:setInFinancial create_:setLocation create_:setStatus create_:takeOutOfPlanning list_file_folders list_projectcrew list_projectequipment list_projectequipmentgroup list_projectfunctiongroups list_projectvehicles update",
  subrentalequipment: "",
  subrentalequipmentgroup: "list_subrentalequipment",
  subrentals:
    "create_tasks list_file_folders list_files list_subrentalequipment list_subrentalequipmentgroup list_tasks",
  subtasks: "update delete",
  suppliers: "create_tasks list_file_folders list_files list_tasks update delete",
  taskassignments: "update delete",
  tasks:
    "create create_subtasks create_taskassignments list_file_folders list_files list_subtasks list_taskassignments update delete",
  taskstatuses: "create update delete",
  taxclasses: "",
  taxschemas: "",
  timeregistration: "create list_files list_timeregistrationactivities update delete",
  timeregistrationactivities: "",
  vehicles: "create create_tasks list_file_folders list_files list_tasks update delete",
  warehousestatuses: "",
  workspace: "get_:getInfo",
};

/** The resources and verbs whose action is named for what it does, not for a record type. */
// i18n-exempt: words served to the crew, which stay English
const NAMED: Readonly<
  Record<string, readonly [name: string, kind: "read" | "project", does: string]>
> = {
  "workspace get_:getInfo": [
    "read_workspace",
    "read",
    "Read the Rentman workspace's own information.",
  ],
  "equipment create_:getAvailability": [
    "read_equipment_availability",
    "read",
    "Read how much of a piece of equipment is available in a period. It changes nothing.",
  ],
  "projecttimes get_:getConnectedItems": [
    "read_projecttime_items",
    "read",
    "Read what is linked to one project time.",
  ],
  "crew create_:addCustomRate": [
    "add_crew_custom_rate",
    "project",
    "Add a custom cost rate, made for one crew member only.",
  ],
  "crew create_:setDefaultRate": [
    "set_crew_default_rate",
    "project",
    "Make one of a crew member's rates their default rate.",
  ],
  "projectequipment create_:addToCombination": [
    "add_equipment_to_combination",
    "project",
    "Add equipment to a combination planned in a project.",
  ],
  "projectequipment create_:changeTimes": [
    "change_projectequipment_times",
    "project",
    "Change the usage or planning period of equipment planned in a project.",
  ],
  "projectequipmentgroup create_:addEquipment": [
    "add_equipment_to_group",
    "project",
    "Add equipment to an equipment group of a project.",
  ],
  "projectfunctions create_:changeTimes": [
    "change_projectfunction_times",
    "project",
    "Change the usage or planning period of a project's crew or transport function, and what happens to what is planned on it.",
  ],
  "projects create_:createFromTemplate": [
    "create_project_from_template",
    "project",
    "Create a project from a project template.",
  ],
  "projects create_:setClient": ["set_project_client", "project", "Set a project's client."],
  "projects create_:setLocation": ["set_project_location", "project", "Set a project's location."],
  "projects create_:setType": ["set_project_type", "project", "Set a project's type."],
  "projects create_:setStatus": [
    "set_project_status",
    "project",
    "Set the status of a project, which sets it on all its subprojects.",
  ],
  "projects create_:cancel": [
    "cancel_project",
    "project",
    "Cancel a project and all its subprojects, with the cleanup Rentman offers for a cancellation.",
  ],
  "projects create_:reserveEquipment": [
    "reserve_project_equipment",
    "project",
    "Reserve a project's planned equipment in the warehouse.",
  ],
  "projects create_:addFunctionFromDefault": [
    "add_function_from_default",
    "project",
    "Add a crew or transport function to a project from a default function.",
  ],
  "rates create_:archive": [
    "archive_rate",
    "project",
    "Archive a rate, so it can no longer be chosen.",
  ],
  "rates create_:unarchive": ["unarchive_rate", "project", "Bring an archived rate back into use."],
  "subprojects create_:setStatus": [
    "set_subproject_status",
    "project",
    "Set a subproject's status.",
  ],
  "subprojects create_:setLocation": [
    "set_subproject_location",
    "project",
    "Set a subproject's location.",
  ],
  "subprojects create_:putInPlanning": [
    "put_subproject_in_planning",
    "project",
    "Put a subproject in the planning.",
  ],
  "subprojects create_:takeOutOfPlanning": [
    "take_subproject_out_of_planning",
    "project",
    "Take a subproject out of the planning.",
  ],
  "subprojects create_:setInFinancial": [
    "set_subproject_in_financial",
    "project",
    "Set whether a subproject counts toward the financial overview.",
  ],
  "subprojects create_:cancel": [
    "cancel_subproject",
    "project",
    "Cancel a subproject, with the cleanup Rentman offers for a cancellation.",
  ],
};

/** An action named for the calls it makes: `pairs` are those the table knows, which no other action makes. */
export type RentmanNamedAction = {
  name: string;
  kind: RentmanKind;
  /** The record type it touches, which is not always the resource it calls: a project's costs are `costs`. */
  record?: string;
  /** Its words to the crew. A yes binds them, so they never name what the server lists now. */
  description: string;
  pairs: RentmanPair[];
};

/** The one action that reads which fields any record type has. */
export const RENTMAN_DESCRIBE = "describe_record";

const pairKey = (resource: string, verb: string) => `${resource} ${verb}`;

// i18n-exempt: words served to the crew, which stay English
const DOES: Readonly<Record<Exclude<RentmanKind, "project">, (record: string) => string>> = {
  read: (record) =>
    `Read Rentman's ${record}: list them, get one by its id, or list the ones under another record where Rentman offers it. A list needs fields.`,
  create: (record) =>
    `Create ${record} in Rentman. ${RENTMAN_DESCRIBE} with resource ${record} returns the fields data takes.`,
  update: (record) =>
    `Update one of Rentman's ${record} by its id. ${RENTMAN_DESCRIBE} with resource ${record} returns the fields data takes.`,
  delete: (record) =>
    `Delete one of Rentman's ${record} by its id. It starts switched off and asks every time.`,
};

/**
 * The action a pair with no name of its own belongs to: its verb, and the
 * record type that verb touches. A verb it does not recognize comes back as a
 * create, so for a pair the table does not hold only a read answer counts.
 */
function byRecord(resource: string, verb: string): Omit<RentmanNamedAction, "pairs"> {
  if (verb === "describe")
    return {
      name: RENTMAN_DESCRIBE,
      kind: "read",
      // i18n-exempt: words served to the crew, which stay English
      description:
        "Read which fields one of Rentman's record types has: what create and update take in data, and what expand accepts.",
    };
  const of = (kind: Exclude<RentmanKind, "project">, record: string) => ({
    name: `${kind}_${record}`,
    kind,
    record,
    description: DOES[kind](record),
  });
  if (verb === "get" || verb === "list") return of("read", resource);
  if (verb.startsWith("list_")) return of("read", verb.slice("list_".length));
  if (verb === "update" || verb === "create_:update") return of("update", resource);
  if (verb === "delete") return of("delete", resource);
  if (verb === "create" || verb === "create_:create") return of("create", resource);
  return of("create", verb.slice("create_".length));
}

const KINDS: readonly RentmanKind[] = ["read", "create", "update", "project", "delete"];

const byPair = new Map<string, RentmanNamedAction>();
const byName = new Map<string, RentmanNamedAction>();
for (const [resource, more] of Object.entries(VERBS))
  for (const verb of [
    "describe",
    ...(resource === "workspace" ? [] : ["get", "list"]),
    ...more.split(" ").filter((word) => word !== ""),
  ]) {
    const named = NAMED[pairKey(resource, verb)];
    const { name, ...rest } = named
      ? { name: named[0], kind: named[1], description: named[2] }
      : byRecord(resource, verb);
    const action = byName.get(name) ?? { name, ...rest, pairs: [] };
    action.pairs.push({ resource, verb });
    byName.set(name, action);
    byPair.set(pairKey(resource, verb), action);
  }

/** The action's place in its kind: record types by name, then the actions with a name of their own as the table lists them. */
const NAMED_ORDER = Object.values(NAMED).map(([name]) => name);
const placeOf = (action: RentmanNamedAction) =>
  action.record !== undefined ? -1 : NAMED_ORDER.indexOf(action.name);

/** Every action named for its calls, in the order Settings lists them. */
export const RENTMAN_NAMED_ACTIONS: readonly RentmanNamedAction[] = [...byName.values()].sort(
  (a, b) =>
    KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
    Number(a.name === RENTMAN_DESCRIBE) - Number(b.name === RENTMAN_DESCRIBE) ||
    placeOf(a) - placeOf(b) ||
    a.name.localeCompare(b.name),
);

/**
 * The action a pair belongs to: the table's, or for a read Rentman added since,
 * the one that reads the record type it touches, so a new way to list costs
 * stays under `read_costs` and its Off. Undefined for every other new pair.
 */
export function rentmanActionOf(resource: string, verb: string): RentmanNamedAction | undefined {
  const known = byPair.get(pairKey(resource, verb));
  if (known) return known;
  const { name, kind } = byRecord(resource, verb);
  return kind === "read" ? byName.get(name) : undefined;
}

/** The verbs that read, whatever resource takes them. */
const READ_VERBS: ReadonlySet<string> = new Set(
  [...byPair.entries()].flatMap(([key, action]) =>
    action.kind === "read" ? [key.slice(key.indexOf(" ") + 1)] : [],
  ),
);

/**
 * What a call does that Rentman added since and no named action takes
 * (`rentmanActionOf`). Only a verb the table knows as a read reads, so any
 * other asks as a change; one that names a delete or a removal, plain or as a
 * named operation, is held with the deletes.
 */
export function rentmanUnknownKind(verb: string): "read" | "change" | "delete" {
  if (READ_VERBS.has(verb)) return "read";
  if (/^(?:[a-z]+_:)?(?:delete|remove)/i.test(verb)) return "delete";
  return "change";
}
