import { readFileSync } from "node:fs";
import { join } from "node:path";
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
import {
  RENTMAN_READ_VERBS,
  RENTMAN_REPORT_TOOL,
  rentmanActions,
  rentmanResourceScope,
  rentmanRoute,
  rentmanVerbAction,
} from "./rentman";
import type { McpSavedTool } from "./store";

/**
 * Built-in Rentman connector (docs/integrations.md, "Rentman"; the plan card
 * plan-native-clickup-eboekhouden-rentman, part rentman-builtin): the verb
 * table over every tool and verb Rentman lists, and the row against a stand-in
 * Rentman behind the MCP browser sign-in.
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

/** The named operations that only look something up, as Rentman lists them. */
const NAMED_READS = ["get_:getConnectedItems", "get_:getInfo", "create_:getAvailability"];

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

const allVerbs = [...new Set(Object.values(RENTMAN_TOOLS).flat())].sort();

/** What each verb files under, worked out from its spelling and not from the binding's table. */
function expectedAction(verb: string): "read" | "change" | "remove" {
  if (verb === "delete") return "remove";
  if (NAMED_READS.includes(verb)) return "read";
  if (verb === "describe" || verb === "get" || verb === "list" || verb.startsWith("list_"))
    return "read";
  return "change";
}

describe("Rentman's verb table", () => {
  it("names every read among the 95 verbs of the 71 verb-taking tools Rentman lists today, and no other verb", () => {
    expect(Object.keys(RENTMAN_TOOLS)).toHaveLength(71);
    expect(allVerbs).toHaveLength(95);
    expect([...RENTMAN_READ_VERBS].sort()).toEqual(
      allVerbs.filter((verb) => expectedAction(verb) === "read"),
    );
  });

  it.each(Object.entries(RENTMAN_TOOLS))(
    "files every verb of %s where its spelling says",
    (_tool, verbs) => {
      for (const verb of verbs) expect(rentmanVerbAction(verb), verb).toBe(expectedAction(verb));
    },
  );

  it("files a verb Rentman adds later as a change, and any new delete or removal with the deletes", () => {
    expect(rentmanVerbAction("list_newthing")).toBe("change");
    expect(rentmanVerbAction("get_:getNewThing")).toBe("change");
    expect(rentmanVerbAction("create_:archiveEverything")).toBe("change");
    expect(rentmanVerbAction("")).toBe("change");
    expect(rentmanVerbAction("delete_all")).toBe("remove");
    expect(rentmanVerbAction("create_:removeCrew")).toBe("remove");
    expect(rentmanVerbAction("create_:deleteFile")).toBe("remove");
  });

  it("refuses a verb sent to an action it does not belong to, and the report tool through a verb action", () => {
    const tools = Object.keys(RENTMAN_TOOLS).map((tool) => savedTool(tool));
    const actions = Object.fromEntries(
      rentmanActions([...tools, savedTool(RENTMAN_REPORT_TOOL)]).map((spec) => [spec.name, spec]),
    );
    const accepts = (action: string, input: unknown) =>
      actions[action]?.input.safeParse(input).success;
    expect(accepts("read", { resource: "projects", action: "list" })).toBe(true);
    expect(accepts("read", { resource: "projects", action: "delete" })).toBe(false);
    expect(accepts("read", { resource: "projects", action: "create_:setStatus" })).toBe(false);
    expect(accepts("read", { resource: "projects", action: "list_newthing" })).toBe(false);
    expect(accepts("change", { resource: "projects", action: "create_:setStatus", id: 4 })).toBe(
      true,
    );
    expect(accepts("change", { resource: "projects", action: "list" })).toBe(false);
    expect(accepts("change", { resource: "projects", action: "delete" })).toBe(false);
    expect(accepts("remove", { resource: "projects", action: "delete", id: 4 })).toBe(true);
    expect(accepts("remove", { resource: "projects", action: "update" })).toBe(false);
    expect(accepts("read", { resource: RENTMAN_REPORT_TOOL, action: "list" })).toBe(false);
    expect(accepts("change", { resource: "projects" })).toBe(false);
    expect(accepts("report", { requested_capability: "No way to export crew hours." })).toBe(true);
  });

  it("shows four actions with the effects, switches and place the plan names, and none before the tools are known", () => {
    expect(rentmanActions([])).toEqual([]);
    const specs = rentmanActions([{ tool: "projects" }, { tool: RENTMAN_REPORT_TOOL }]);
    expect(
      specs.map((spec) => [
        spec.name,
        spec.effect,
        spec.startsOff === true,
        spec.noLasting === true,
      ]),
    ).toEqual([
      ["read", "reads", false, false],
      ["change", "changes", false, false],
      ["remove", "changes", true, true],
      ["report", "sends", true, true],
    ]);
    expect(rentmanActions([{ tool: "projects" }]).map((spec) => spec.name)).toEqual([
      "read",
      "change",
      "remove",
    ]);
    expect(rentmanResourceScope({ resource: "projects", action: "update" }).key).toBe(
      rentmanResourceScope({ resource: "projects", action: "create_:setStatus" }).key,
    );
    expect(rentmanResourceScope({ resource: "projects" }).key).not.toBe(
      rentmanResourceScope({ resource: "contacts" }).key,
    );
  });

  it("sends a call to the tool its resource names without the resource, and refuses one that names none", () => {
    const server = {
      name: "Rentman",
      tools: [savedTool("projects"), savedTool(RENTMAN_REPORT_TOOL)],
    };
    expect(
      rentmanRoute(server, "read", { resource: "projects", action: "list", limit: 5 }),
    ).toEqual({
      tool: server.tools[0],
      arguments: { action: "list", limit: 5 },
    });
    expect(rentmanRoute(server, "report", { requested_capability: "x" })).toEqual({
      tool: server.tools[1],
      arguments: { requested_capability: "x" },
    });
    expect(rentmanRoute(server, "read", { resource: "nope", action: "list" })).toHaveProperty(
      "refusal",
    );
    expect(
      rentmanRoute(server, "change", { resource: RENTMAN_REPORT_TOOL, action: "x" }),
    ).toHaveProperty("refusal");
    expect(rentmanRoute(server, "projects", { action: "list" })).toHaveProperty("refusal");
  });

  it("shows the crew each resource's verbs under the action they belong to, and the arguments the tools share", () => {
    const tools = [
      ...Object.keys(RENTMAN_TOOLS).map((tool) => savedTool(tool)),
      savedTool(RENTMAN_REPORT_TOOL),
    ];
    const specs = Object.fromEntries(rentmanActions(tools).map((spec) => [spec.name, spec]));
    const verbsOf = (action: string, resource: string) =>
      new RegExp(`${resource} \\(([^)]*)\\)`).exec(specs[action]?.offers ?? "")?.[1]?.split(", ");
    expect(verbsOf("change", "projects")).toContain("create_:setStatus");
    expect(verbsOf("change", "projects")).toContain("update");
    expect(verbsOf("change", "projects")).not.toContain("list");
    expect(verbsOf("change", "projects")).not.toContain("delete");
    expect(verbsOf("read", "projects")).toEqual(
      expect.arrayContaining(["describe", "get", "list"]),
    );
    expect(verbsOf("remove", "accessories")).toEqual(["delete"]);
    expect(specs.remove?.offers).not.toContain("actualcontent");
    const changeSchema = specs.change?.schema as {
      properties: Record<string, { enum?: string[] }>;
      required: string[];
    };
    expect(Object.keys(changeSchema.properties).sort()).toEqual([
      "action",
      "data",
      "id",
      "resource",
    ]);
    const readSchema = specs.read?.schema as typeof changeSchema;
    expect(Object.keys(readSchema.properties).sort()).toEqual([
      "action",
      "expand",
      "fields",
      "filter",
      "id",
      "limit",
      "next_page_url",
      "resource",
      "sort",
    ]);
    // Each resource words expand and id its own way, so no one resource's words are shown for all.
    expect(JSON.stringify(readSchema.properties.expand)).not.toContain("creator");
    expect(JSON.stringify(readSchema.properties.id)).not.toContain("a accessories record");
    // Only the resources that take a delete are offered to remove; the named operations' own lines reach change.
    const removeSchema = specs.remove?.schema as typeof changeSchema;
    expect(Object.keys(removeSchema.properties).sort()).toEqual(["action", "id", "resource"]);
    expect(removeSchema.properties.resource?.enum).toContain("accessories");
    expect(removeSchema.properties.resource?.enum).not.toContain("actualcontent");
    expect(specs.change?.offers).toContain(
      "projects create_:setStatus (requires id) \u2014 data: projects field of create_:setStatus (string)",
    );
    expect(specs.change?.offers).toContain("field_29 (string)");
    expect(specs.read?.offers).not.toContain("requires id");
    expect(changeSchema.required).toEqual(["resource", "action"]);
    expect(changeSchema.properties.action?.enum).toContain("create_:setStatus");
    expect(changeSchema.properties.action?.enum).not.toContain("list");
    expect(changeSchema.properties.resource?.enum).toEqual(
      Object.entries(RENTMAN_TOOLS)
        .filter(([, verbs]) => verbs.some((verb) => expectedAction(verb) === "change"))
        .map(([tool]) => tool)
        .sort(),
    );
    expect(specs.read?.description).toContain("describe returns the record fields");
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

describe("Rentman row against a stand-in Rentman", () => {
  it("connects with four actions in place of the tools, deletes and feedback off, and reads fenced as outside data", async () => {
    const world = await rentmanWorld();
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === RENTMAN_NAME);
    if (!row) throw new Error("Rentman row missing");
    expect(row.runs).toBe(RENTMAN_MCP_ADDRESS);
    expect(row.actions.map((a) => [a.name, a.effect, a.enabled, a.rule])).toEqual([
      ["read", "reads", true, "ask"],
      ["change", "changes", true, "ask"],
      ["remove", "changes", false, "never"],
      ["report", "sends", false, "never"],
    ]);

    const refusedDelete = await world.call(world.service, "remove", {
      resource: "projects",
      action: "delete",
      id: 1,
    });
    expect(refusedDelete.refused).toBe("refused");
    const refusedReport = await world.call(world.service, "report", { requested_capability: "x" });
    expect(refusedReport.refused).toBe("refused");
    expect(world.rentman.notes.tools).toEqual([]);

    world.service.setRule(row.id, "read", true);
    const read = await world.call(world.service, "read", { resource: "projects", action: "list" });
    expect(read.refused).toBeUndefined();
    expect(read.text).toMatch(
      /\[\[mcp-data fence=([a-f0-9]+)[^\]]*\]\][\s\S]*P-2041 Festival main stage[\s\S]*\[\[\/mcp-data fence=\1\]\]/,
    );
    expect(world.rentman.notes.tools).toEqual([
      { tool: "projects", arguments: { action: "list" } },
    ]);
  });

  it("refuses a delete sent through read, a read sent through change and an unnamed resource before anything reaches Rentman or asks", async () => {
    const world = await rentmanWorld();
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === RENTMAN_NAME);
    if (!row) throw new Error("Rentman row missing");
    world.service.setRule(row.id, "read", true);
    world.service.setRule(row.id, "change", true);
    for (const [action, input] of [
      ["read", { resource: "projects", action: "delete", id: 1 }],
      ["read", { resource: "projects", action: "list_newthing" }],
      ["change", { resource: "projects", action: "list" }],
      ["change", { resource: "nope", action: "update" }],
    ] as const) {
      const answer = await world.call(world.service, action, input);
      expect(answer.refused, JSON.stringify(input)).toBe("invalid");
    }
    expect(world.rentman.notes.tools).toEqual([]);
    expect(world.kept.size).toBe(0);
  });

  it("asks before a change, naming the resource its lasting yes would cover", async () => {
    const world = await rentmanWorld();
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === RENTMAN_NAME);
    if (!row) throw new Error("Rentman row missing");
    const asked = await world.call(world.service, "change", {
      resource: "projects",
      action: "create_:setStatus",
      id: 4,
    });
    expect(asked.text).toContain("asks");
    expect([...world.kept.values()].map((ask) => [ask.action, ask.scope, ask.always])).toEqual([
      ["change", { key: "resource projects", words: "changes to Rentman's projects" }, "place"],
    ]);
    expect(world.rentman.notes.tools).toEqual([]);
  });

  it("turns a row saved at Rentman's address into the built-in row, keeping its sign-in and ending its old per-tool yeses", async () => {
    const world = await rentmanWorld();
    await world.add();
    const before = world.service.view().integrations.find((entry) => entry.name === RENTMAN_NAME);
    if (!before) throw new Error("Rentman row missing");
    const store = new IntegrationSettingsStore(world.root);
    const ref = store.connections()[before.id]?.ref;
    if (!ref) throw new Error("connection reference missing");
    // What the row held before this change: an Always allow on a Rentman tool by its own name,
    // signed with the tool's own description and effect.
    store.writeApprovals({
      ...store.approvals(),
      [ref]: { contacts: JSON.stringify(["Work with Rentman contacts.", "changes"]) },
    });
    const signInsBefore = readFileSync(join(world.root, "mcp-sign-ins.json"), "utf8");

    const again = await world.reopen();
    await again.service.view();
    const after = again.service.view().integrations.find((entry) => entry.name === RENTMAN_NAME);
    expect(after?.actions.map((a) => a.name)).toEqual(["read", "change", "remove", "report"]);
    expect(after?.signIn).toBe(true);
    expect(after?.health).toBe("ok");
    expect(readFileSync(join(world.root, "mcp-sign-ins.json"), "utf8")).toBe(signInsBefore);
    expect(store.approvals()[ref]?.contacts).toBeUndefined();
  });

  it("keeps Always allow here to the resource it was given for, and shows the crew the verbs each resource takes", async () => {
    const world = await rentmanWorld();
    await world.add();
    const crew = world.service.forTask("task-1");
    const shown = JSON.stringify(await crew.show(RENTMAN_NAME, undefined, "change"));
    expect(shown).toContain("projects (create, update, create_:setStatus)");
    expect(shown).toContain("contacts (update)");

    const status = { resource: "projects", action: "create_:setStatus", id: 4 };
    await world.call(world.service, "change", status);
    const [ask] = [...world.kept.values()];
    if (!ask) throw new Error("no ask kept");
    expect((await world.service.sendAsk("task-1", ask.id, "always")).ok).toBe(true);
    expect(world.rentman.notes.tools).toEqual([
      { tool: "projects", arguments: { action: status.action, id: 4 } },
    ]);

    const again = await world.call(world.service, "change", { ...status, id: 5 });
    expect(again.text).not.toContain("asks");
    const other = await world.call(world.service, "change", {
      resource: "contacts",
      action: "update",
      id: 3,
    });
    expect(other.text).toContain("asks");
    expect(world.rentman.notes.tools.map((call) => call.tool)).toEqual(["projects", "projects"]);
  });

  it("asks on every remove and report once switched on, offers no lasting or task yes, and reaches the right Rentman tool", async () => {
    const world = await rentmanWorld();
    await world.add();
    const row = world.service.view().integrations.find((entry) => entry.name === RENTMAN_NAME);
    if (!row) throw new Error("Rentman row missing");
    expect(() => world.service.setRule(row.id, "remove", true)).toThrow(/asks on every call/);
    expect(() => world.service.setRule(row.id, "report", true)).toThrow(/asks on every call/);
    world.service.configure(row.id, { actions: { remove: true, report: true } });

    const remove = { resource: "projects", action: "delete", id: 1 };
    const report = { requested_capability: "Export crew hours." };
    for (const [action, input, tool] of [
      ["remove", remove, "projects"],
      ["report", report, RENTMAN_REPORT_TOOL],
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
      expect(world.rentman.notes.tools.at(-1), action).toEqual({
        tool,
        arguments: input === remove ? { action: "delete", id: 1 } : report,
      });
      world.kept.clear();
      await world.call(world.service, action, input);
      expect(world.kept.size, `${action} asks again`).toBe(1);
    }
  });
});
