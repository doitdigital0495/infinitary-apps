import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NOTES_URI,
  type NotesHttpServer,
  pageTitle,
  pageUri,
  SAMPLE_NOTES,
  serveNotesHttp,
} from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { atUtilityQos } from "../../../utilityQos";
import { reconcileRows } from "../../connectionRows";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import { MCP_READ_RESOURCE, mcpIntegration, READ_RESOURCE_DESCRIPTION } from "./mcpIntegration";
import { type McpSavedResource, type McpSavedServer, McpServerStore } from "./store";

/**
 * Read a resource's Always allow outlives the server's resource list
 * (INF-8365 part 2, "Keep the resource list out of what Always allow
 * checks"): its description is fixed, the addresses the crew reads sit
 * beside it unbound, and a yes saved under the earlier wording, which named
 * the addresses, carries over once.
 */

vi.setConfig({ testTimeout: 10_000 });

vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const TASK = "task-read-resource";
const REASON = "Read the notes the weekly summary needs.";
/** The signature an earlier build saved for a yes, as `action-approvals.json` holds it. */
const saved = (description: string) => JSON.stringify([description, "reads"]);
const CURRENT = saved("Read one of the server's resources by its address.");

const opened: { service: IntegrationsService; http: NotesHttpServer }[] = [];

afterEach(async () => {
  for (const { service, http } of opened.splice(0)) {
    await service.dispose();
    await http.close();
  }
});

function binding(root: string, changed?: () => void) {
  return mcpIntegration({
    root,
    env: () => hostEnv(),
    belowUi: (file, args) => atUtilityQos(file, args),
    cwd: () => root,
    version: "0.0.0-test",
    changed: () => changed?.(),
  });
}

/** A service over a folder with the MCP binding alone, keeping asks and a task's allowances in memory. */
function serviceIn(root: string, allowances: IntegrationAllowance[] = []) {
  const asks: IntegrationAsk[] = [];
  let service: IntegrationsService | undefined;
  service = new IntegrationsService({
    bindings: [binding(root, () => service?.changed())],
    store: new IntegrationSettingsStore(root),
    asks: {
      keep: (_taskId, ask) => {
        asks.push(ask);
      },
      take: () => ({ refused: "not taken here" }),
      record: () => {},
      allowances: (taskId) => (taskId === TASK ? allowances : []),
    },
  });
  return { service, asks };
}

async function notesServer(
  root: string,
  offered: () => readonly string[],
  allowances?: IntegrationAllowance[],
) {
  const http = await serveNotesHttp("modern", undefined, undefined, offered);
  const { service, asks } = serviceIn(root, allowances);
  opened.push({ service, http });
  const { id } = await service.add("mcp", { name: "Notes", runs: http.url });
  const read = (uri: string) =>
    service.call({ kind: "task", taskId: TASK }, "Notes", MCP_READ_RESOURCE, { uri }, REASON);
  const approvals = () =>
    JSON.parse(readFileSync(join(root, "action-approvals.json"), "utf8")) as Record<
      string,
      Record<string, string>
    >;
  const ref = () =>
    (service.roster().find((row) => row.name === "Notes")?.connection as string | undefined) ?? "";
  const rule = () =>
    service
      .view()
      .integrations.find((row) => row.id === id)
      ?.actions.find((action) => action.name === MCP_READ_RESOURCE)?.rule;
  return { service, asks, id, read, approvals, ref, rule };
}

describe("Read a resource on an MCP server", () => {
  it("keeps its Always allow while the server gains and loses resources, its last one included", async () => {
    const root = scratchDir("mcp-read-resource-");
    let offered = [NOTES_URI];
    const notes = await notesServer(root, () => offered);
    const server = () =>
      (JSON.parse(readFileSync(join(root, "mcp.json"), "utf8")) as { servers: McpSavedServer[] })
        .servers[0];
    const marks = join(root, "mcp-no-resources.json");
    const revision = notes.service
      .view()
      .integrations.find((row) => row.id === notes.id)?.runsRevision;
    notes.service.setRule(notes.id, MCP_READ_RESOURCE, true, revision);

    expect((await notes.read(NOTES_URI)).text).toContain(`1. ${SAMPLE_NOTES[0]}`);
    offered = [NOTES_URI, pageUri("monday")];
    await notes.service.check(notes.id);
    expect((await notes.read(pageUri("monday"))).text).toContain(`${pageTitle("monday")}: 1.`);
    // The captain's answer on the review: Read a resource stays while the server lists none.
    offered = [];
    await notes.service.check(notes.id);
    // The captain's answer on the review: the mark lives in a file of its own, so a build
    // that does not know it still reads mcp.json whole.
    expect(server()).toEqual(expect.objectContaining({ resources: [] }));
    expect(server()).not.toHaveProperty("noResources");
    expect(JSON.parse(readFileSync(marks, "utf8"))).toEqual({ servers: [server()?.id] });
    expect(notes.rule()).toBe("allow");
    offered = [pageUri("monday")];
    await notes.service.check(notes.id);
    expect(existsSync(marks)).toBe(false);
    expect((await notes.read(pageUri("monday"))).text).toContain(`${pageTitle("monday")}: 1.`);

    expect(notes.asks).toEqual([]);
    expect(notes.rule()).toBe("allow");
    expect(notes.approvals()[notes.ref()]?.[MCP_READ_RESOURCE]).toBe(CURRENT);
  });

  it("lists the addresses it offers after its description, the first 20 by name", async () => {
    const root = scratchDir("mcp-read-resource-list-");
    let offered = [NOTES_URI];
    const notes = await notesServer(root, () => offered);
    const described = () =>
      (notes.service.show("Notes", MCP_READ_RESOURCE) as { action: { description: string } }).action
        .description;
    expect(described()).toBe(
      "Read one of the server's resources by its address. Its resources now: notes://all (All notes).",
    );

    const pages = Array.from({ length: 22 }, (_, index) => `p${index + 1}`);
    offered = [NOTES_URI, ...pages.map(pageUri)];
    await notes.service.check(notes.id);
    const named = [
      "notes://all (All notes)",
      ...pages.slice(0, 19).map((page) => `${pageUri(page)} (${pageTitle(page)})`),
    ];
    expect(described()).toBe(
      `Read one of the server's resources by its address. Its resources now: ${named.join(", ")}, and 3 more.`,
    );

    offered = [];
    await notes.service.check(notes.id);
    expect(described()).toBe(
      "Read one of the server's resources by its address. Its resources now: none.",
    );
  });

  it("carries over a yes saved under the earlier wording for the resources it offers now", async () => {
    const root = scratchDir("mcp-read-resource-carry-");
    const notes = await notesServer(root, () => [NOTES_URI]);
    const ref = notes.ref();
    const earlier = saved(
      "Read one of the server's resources by its address: notes://all (All notes).",
    );
    new IntegrationSettingsStore(root).writeApprovals({ [ref]: { [MCP_READ_RESOURCE]: earlier } });

    expect(notes.rule()).toBe("allow");
    expect(notes.approvals()[ref]?.[MCP_READ_RESOURCE]).toBe(CURRENT);
    expect((await notes.read(NOTES_URI)).text).toContain(`1. ${SAMPLE_NOTES[0]}`);
    expect(notes.asks).toEqual([]);
  });

  it("forgets a yes saved under the earlier wording for other resources, and the read asks", async () => {
    const root = scratchDir("mcp-read-resource-stale-");
    const notes = await notesServer(root, () => [NOTES_URI]);
    const ref = notes.ref();
    const stale = saved(
      "Read one of the server's resources by its address: notes://all (All notes), notes://page/gone (Page gone).",
    );
    new IntegrationSettingsStore(root).writeApprovals({ [ref]: { [MCP_READ_RESOURCE]: stale } });

    expect(notes.rule()).toBe("ask");
    expect(notes.approvals()[ref]).toBeUndefined();
    expect((await notes.read(NOTES_URI)).text).toContain("The app raised its approval card");
    expect(notes.asks.map((ask) => ask.kind === "integration" && ask.action)).toEqual([
      MCP_READ_RESOURCE,
    ]);
  });

  it("lets a task's allowance kept under the earlier wording cover the read", async () => {
    const root = scratchDir("mcp-read-resource-task-");
    const allowances: IntegrationAllowance[] = [];
    const notes = await notesServer(root, () => [NOTES_URI], allowances);
    allowances.push({
      connection: notes.ref(),
      action: MCP_READ_RESOURCE,
      signature: saved(
        "Read one of the server's resources by its address: notes://all (All notes).",
      ),
      scope: "",
      words: "any input",
      mark: "",
      at: Date.now(),
      card: "integration-ask-earlier",
    });

    expect((await notes.read(NOTES_URI)).text).toContain(`1. ${SAMPLE_NOTES[0]}`);
    expect(notes.asks).toEqual([]);
  });
});

/**
 * The rule, checked over generated listings with a fixed seed: while the
 * server declares resources, Read a resource's Always allow given under one
 * listing holds at every later one, a listing of none included (the
 * captain's answer on the review); a yes saved under the earlier
 * wording carries over exactly when that wording named the same first 20
 * addresses, titles and count as the listing now; any other wording is forgotten.
 */
describe("Read a resource's Always allow over generated listings", () => {
  const POOL = [
    "notes://all",
    "notes://page/a",
    "notes://page/b",
    "file:///Notes, März.md",
    "notes://x",
  ];
  let seed = 8365;
  const next = (below: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % below;
  };
  const listing = (none = false): McpSavedResource[] => {
    // Mostly short lists from a small pool, so equal listings come up often; some past 20.
    if (none && next(5) === 0) return [];
    const length = next(5) === 0 ? 19 + next(4) : 1 + next(3);
    return Array.from({ length }, (_, index) => {
      const uri = index < 3 ? (POOL[next(POOL.length)] as string) : `notes://page/${index}`;
      return { uri, name: `n${next(2)}`, ...(next(3) === 0 ? { title: "Weekly, plan" } : {}) };
    });
  };
  /** Two listings an earlier build worded alike: the same first 20 addresses and titles, and the same count. */
  const alike = (a: McpSavedResource[], b: McpSavedResource[]) =>
    a.length === b.length &&
    a
      .slice(0, 20)
      .every(
        (resource, index) =>
          resource.uri === b[index]?.uri &&
          (resource.title ?? resource.name) === (b[index]?.title ?? b[index]?.name),
      );
  const earlierWording = (resources: McpSavedResource[]) => {
    const named = resources
      .slice(0, 20)
      .map((resource) => `${resource.uri} (${resource.title ?? resource.name})`);
    const more = resources.length - named.length;
    return `Read one of the server's resources by its address: ${named.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
  };

  function rowsFor(root: string, resources: McpSavedResource[]) {
    new McpServerStore(root).write([
      {
        id: "mcp-notes",
        name: "Notes",
        runs: "./notes-mcp",
        health: "ok",
        tools: [],
        resources,
        subscribe: false,
        // As the binding saves a server that declares resources and lists none.
        ...(resources.length === 0 ? { noResources: true as const } : {}),
      },
    ]);
    return binding(root)
      .connections()
      .map((connection) => ({ connection, ref: "", settings: {} }));
  }

  it("holds a yes through every listing and carries the earlier wording only for a listing worded alike", () => {
    for (let round = 0; round < 60; round++) {
      const root = scratchDir("mcp-read-resource-rule-");
      const store = new IntegrationSettingsStore(root);
      const first = listing();
      const rows = rowsFor(root, first);
      reconcileRows(store, rows);
      const ref = rows[0]?.ref ?? "";
      const kind = next(3);
      const kept =
        kind === 0
          ? CURRENT
          : kind === 1
            ? saved(earlierWording(first))
            : saved(`${READ_RESOURCE_DESCRIPTION} Reworded ${round}.`);
      store.writeApprovals({ [ref]: { [MCP_READ_RESOURCE]: kept } });
      let holds = kind !== 2;
      for (let step = 0; step < 5; step++) {
        const now = step === 0 && kind === 1 && next(2) === 0 ? first : listing(true);
        // The earlier wording is only ever read at the first listing after it was saved.
        if (step === 0 && kind === 1) holds = alike(first, now);
        reconcileRows(store, rowsFor(root, now));
        expect(
          store.approvals()[ref]?.[MCP_READ_RESOURCE],
          JSON.stringify({ round, step, kind }),
        ).toBe(holds ? CURRENT : undefined);
      }
    }
  });
});
