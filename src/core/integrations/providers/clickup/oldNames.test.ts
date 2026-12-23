import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CHANNEL,
  type ClickUpStandIn,
  COMMENT,
  clickUpStandIn,
  DOC,
  FIELD_STAGE,
  FOLDER,
  LIST,
  LIST_TWO,
  MESSAGE,
  NOW,
  PAGE,
  SPACE,
  TASK,
  TASK_TWO,
  TOKEN,
  VIEW,
} from "../../../../../tests/helpers/clickupStandIn";
import {
  type ConnectedClickUp,
  connectedClickUp,
} from "../../../../../tests/helpers/connectedClickUp";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import type { IntegrationActionSpec, IntegrationBinding } from "../../binding";
import { IntegrationsService } from "../../service";
import { IntegrationSettingsStore } from "../../store";
import { clickupIntegration } from "./clickupIntegration";
import { SHIPPED } from "./oldNames";

/**
 * The accepted plan: `read`, `change` and `comment` keep working as old
 * names. Each old call is exactly one new action and follows that action's
 * rule, sends what it sent before, and needs nothing saved to be changed.
 */

const V3 = "/v3/workspaces/42";
type Sent = string | [line: string, body: unknown];
type Old = {
  name: "read" | "change" | "comment";
  input: Record<string, unknown>;
  is: string;
  /** What ClickUp is asked beside the read that holds a task to its List. */
  sent: Sent;
};

const read = (path: string, is: string, sent = `GET ${path}`, query?: object): Old => ({
  name: "read",
  input: { path, ...(query ? { query } : {}) },
  is,
  sent,
});
const change = (
  method: string,
  path: string,
  is: string,
  body?: unknown,
  sends: unknown = body,
  over: Record<string, unknown> = { list_id: LIST },
): Old => ({
  name: "change",
  input: { method, path, ...(body === undefined ? {} : { body }), ...over },
  is,
  sent: sends === undefined ? `${method} ${path}` : [`${method} ${path}`, sends],
});
const comment = (path: string, is: string, body: object, sends: object, list?: string): Old => ({
  name: "comment",
  input: { path, body, ...(list ? { list_id: list } : {}) },
  is,
  sent: [`POST ${path}`, sends],
});

/** Every route the three old actions took, with the inputs they were called with. */
const OLD: Old[] = [
  read("/v2/user", "get_current_user"),
  read("/v2/team", "list_workspaces"),
  read("/v2/team/42/space", "list_spaces", "GET /v2/team/42/space?archived=false", {
    archived: "false",
  }),
  read(`/v2/space/${SPACE}`, "get_space"),
  read(`/v2/space/${SPACE}/folder`, "list_folders"),
  read(`/v2/folder/${FOLDER}`, "get_folder"),
  read(`/v2/folder/${FOLDER}/list`, "list_lists"),
  read(`/v2/space/${SPACE}/list`, "list_lists"),
  read(`/v2/list/${LIST}`, "get_list", "GET /v2/list/901?include_markdown_description=false"),
  read(
    `/v2/list/${LIST}/task`,
    "list_tasks",
    "GET /v2/list/901/task?page=1&statuses[]=to do&include_closed=true&assignees[]=7",
    { "statuses[]": ["to do"], "assignees[]": 7, page: "1", include_closed: "true" },
  ),
  read(
    `/v2/task/${TASK}`,
    "get_task",
    `GET /v2/task/${TASK}?include_subtasks=true&include_markdown_description=false`,
    { include_subtasks: true },
  ),
  read("/v2/team/42/task", "filter_tasks", "GET /v2/team/42/task?page=0&project_ids[]=70", {
    page: 0,
    "project_ids[]": [FOLDER],
  }),
  read(`/v2/task/${TASK}/time_in_status`, "get_time_in_status"),
  read("/v2/team/42/view", "list_views"),
  read(`/v2/space/${SPACE}/view`, "list_views"),
  read(`/v2/folder/${FOLDER}/view`, "list_views"),
  read(`/v2/list/${LIST}/view`, "list_views"),
  read(`/v2/view/${VIEW}`, "get_view"),
  read(`/v2/view/${VIEW}/task`, "list_view_tasks", `GET /v2/view/${VIEW}/task?page=2`, { page: 2 }),
  read(`/v2/list/${LIST}/field`, "list_custom_fields"),
  read(`/v2/folder/${FOLDER}/field`, "list_custom_fields"),
  read(`/v2/space/${SPACE}/field`, "list_custom_fields"),
  read("/v2/team/42/field", "list_custom_fields"),
  read(`/v2/space/${SPACE}/tag`, "list_space_tags"),
  read(`/v2/task/${TASK}/member`, "list_task_members"),
  read(`/v2/list/${LIST}/member`, "list_list_members"),
  read(`/v2/task/${TASK}/comment`, "list_task_comments"),
  read(`/v2/list/${LIST}/comment`, "list_list_comments"),
  read(`/v2/view/${VIEW}/comment`, "list_view_comments"),
  read(`/v2/comment/${COMMENT}/reply`, "list_comment_replies"),
  read(
    "/v2/team/42/time_entries",
    "list_time_entries",
    "GET /v2/team/42/time_entries?include_location_names=false&start_date=1797000000000&assignee=7,8",
    { start_date: "1797000000000", assignee: "7,8" },
  ),
  read("/v2/team/42/time_entries/current", "get_running_timer"),
  read("/v2/team/42/time_entries/4001", "get_time_entry"),
  read(`${V3}/docs`, "list_docs"),
  read(`${V3}/docs/${DOC}`, "get_doc"),
  read(`${V3}/docs/${DOC}/page_listing`, "list_doc_pages"),
  read(`${V3}/docs/${DOC}/pages`, "read_doc_pages"),
  read(`${V3}/docs/${DOC}/pages/${PAGE}`, "read_doc_page"),
  read(`${V3}/chat/channels`, "list_channels"),
  read(`${V3}/chat/channels/${CHANNEL}`, "get_channel"),
  read(`${V3}/chat/channels/${CHANNEL}/members`, "list_channel_members"),
  read(`${V3}/chat/channels/${CHANNEL}/messages`, "list_channel_messages"),
  read(`${V3}/chat/messages/${MESSAGE}/replies`, "list_message_replies"),
  read(`${V3}/tasks/${TASK}/lists`, "list_task_lists"),
  read(`${V3}/tasks/${TASK}/tags`, "list_task_tags"),

  change("POST", "/v2/list/901/task", "create_task", { name: "A", due_date: 1797940800000 }),
  change("POST", "/v2/list/901/task", "create_subtask", { name: "A", parent: TASK }),
  change("PUT", `/v2/task/${TASK}`, "rename_task", { name: "B" }),
  change(
    "PUT",
    `/v2/task/${TASK}`,
    "set_task_description",
    { markdown_description: "# B" },
    { markdown_content: "# B" },
  ),
  change("PUT", `/v2/task/${TASK}`, "set_task_status", { status: "done" }),
  change("PUT", `/v2/task/${TASK}`, "set_task_priority", { priority: null }),
  change("PUT", `/v2/task/${TASK}`, "set_task_assignees", { assignees: { add: [8], rem: [] } }),
  change("PUT", `/v2/task/${TASK}`, "set_task_start_date", { start_date: 1797940800000 }),
  change("PUT", `/v2/task/${TASK}`, "set_task_due_date", {
    due_date: 1797940800000,
    due_date_time: true,
  }),
  change("PUT", `/v2/task/${TASK}`, "set_task_time_estimate", { time_estimate: 60000 }),
  change("PUT", `/v2/task/${TASK}`, "set_task_type", { custom_item_id: 1001 }),
  change("PUT", `/v2/task/${TASK}`, "set_task_parent", { parent: TASK_TWO }),
  change("PUT", `/v2/task/${TASK}`, "archive_task", { archived: true }),
  change("PUT", `/v2/task/${TASK}`, "unarchive_task", { archived: false }),
  change("POST", `/v2/task/${TASK}/field/${FIELD_STAGE}`, "set_custom_field", {
    value: "opt-draft",
  }),
  change("DELETE", `/v2/task/${TASK}/field/${FIELD_STAGE}`, "clear_custom_field"),
  change("POST", `/v2/task/${TASK}/tag/Urgent`, "add_tag"),
  change("DELETE", `/v2/task/${TASK}/tag/Launch`, "remove_tag"),
  change("PUT", `${V3}/tasks/${TASK}/home_list/${LIST_TWO}`, "move_task", {
    move_custom_fields: true,
  }),
  change("PUT", "/v2/list/901", "rename_list", { name: "B" }, { name: "B" }, {}),
  change("PUT", "/v2/list/901", "update_list_description", { content: "B" }, { content: "B" }, {}),
  change("PUT", "/v2/list/901", "set_list_details", { priority: 2 }, { priority: 2 }, {}),
  change("POST", "/v2/team/42/time_entries", "create_time_entry", {
    tid: TASK,
    start: 1797900000000,
    duration: 60000,
  }),
  change("PUT", "/v2/team/42/time_entries/4001", "update_time_entry", { description: "B" }),
  change("POST", "/v2/team/42/time_entries/start", "start_timer", { tid: TASK }),
  change("POST", "/v2/team/42/time_entries/stop", "stop_timer"),
  change("POST", `${V3}/docs/${DOC}/pages`, "create_doc_page", { name: "B" }),
  change("PUT", `${V3}/docs/${DOC}/pages/${PAGE}`, "update_doc_page", { content: "B" }),
  change("PUT", `${V3}/docs/${DOC}/pages/${PAGE}`, "rename_doc_page", { name: "B" }),
  change("PUT", `${V3}/docs/${DOC}/pages/${PAGE}`, "append_doc_page", {
    content: "B",
    content_edit_mode: "append",
  }),

  comment(
    `/v2/task/${TASK}/comment`,
    "comment_on_task",
    { comment_text: "Hi" },
    { comment_text: "Hi", notify_all: false },
    LIST,
  ),
  comment(
    "/v2/list/901/comment",
    "comment_on_list",
    { comment_text: "Hi", notify_all: true },
    { comment_text: "Hi", notify_all: true },
  ),
  comment(
    `${V3}/chat/channels/${CHANNEL}/messages`,
    "send_channel_message",
    { content: "Hi", type: "message" },
    { content: "Hi", type: "message" },
  ),
  comment(
    `${V3}/chat/messages/${MESSAGE}/replies`,
    "reply_to_channel_message",
    { content: "Hi", type: "message" },
    { content: "Hi", type: "message" },
  ),
];

describe("an old ClickUp call", () => {
  let clickup: ConnectedClickUp;
  beforeAll(async () => {
    clickup = await connectedClickUp();
  });
  afterAll(() => clickup.close());
  beforeEach(() => clickup.forget());

  it.each(OLD.map((old) => ({ ...old, title: `${old.name} ${old.input.path} is ${old.is}` })))(
    "$title",
    async ({ name, input, is, sent }) => {
      const id = clickup.starting.id;
      // Off, the one action it means refuses it by its own name, and nothing leaves.
      clickup.service.configure(id, { actions: { [is]: false } });
      const off = await clickup.ask(name, input);
      expect(off.refused).toBeTruthy();
      expect(off.text).toContain(`${is} is off`);
      expect(clickup.seen).toEqual([]);

      clickup.service.configure(id, { actions: { [is]: true } });
      clickup.service.setRule(id, is, true);
      const answer = await clickup.ask(name, input);
      expect(answer.refused, answer.text).toBeUndefined();
      const all = clickup.seen.map((one) =>
        one.body === undefined ? one.line : [one.line, one.body],
      );
      expect(all).toContainEqual(sent);
      const writes = clickup.seen.filter((one) => one.method !== "GET");
      expect(writes).toHaveLength(name === "read" ? 0 : 1);
      if (name === "read") expect(all).toHaveLength(1);
    },
  );

  it("answers a read as it did, in ClickUp's own words", async () => {
    const { facts } = await clickup.ask("read", { path: `/v2/list/${LIST}/task` });
    expect(facts).toMatchObject({
      last_page: true,
      tasks: [{ id: TASK, status: { status: "in review" }, custom_fields: [{ value: 1 }, {}] }],
    });
  });

  it.each([
    [
      "several changes in one body, which are asked one by one",
      {
        method: "PUT",
        path: `/v2/task/${TASK}`,
        body: { name: "B", status: "done" },
        list_id: LIST,
      },
      "call rename_task, set_task_status",
    ],
    [
      "a field no action changes",
      { method: "PUT", path: `/v2/task/${TASK}`, body: { colour: "red" }, list_id: LIST },
      "No action changes a task's colour",
    ],
    [
      "another workspace's path",
      { method: "POST", path: "/v2/team/43/time_entries/stop" },
      "This row reads workspace 42; the path names 43",
    ],
    [
      "deleting a task",
      { method: "DELETE", path: `/v2/task/${TASK}`, list_id: LIST },
      "is not a route",
    ],
    [
      "a route only a new action takes",
      { method: "DELETE", path: "/v2/checklist/c-1", list_id: LIST },
      "is not a route",
    ],
    [
      "a comment posted as a change",
      { method: "POST", path: `/v2/task/${TASK}/comment`, body: { comment_text: "Hi" } },
      "is not a route",
    ],
  ])("refuses %s", async (_what, input, says) => {
    const answer = await clickup.ask("change", input);
    expect(answer.refused).toBe("invalid");
    expect(answer.text).toContain(says);
    expect(clickup.seen).toEqual([]);
  });
});

describe("what a person chose for the three old ClickUp actions", () => {
  let standIn: ClickUpStandIn;
  let root: string;
  beforeEach(async () => {
    standIn = await clickUpStandIn();
    root = mkdtempSync(join(tmpdir(), "inf-clickup-old-"));
  });
  afterEach(async () => {
    await standIn.close();
    rmSync(root, { recursive: true, force: true });
  });

  /** The build that had the three actions, or the one that has the 113, over the same saved files. */
  function apps() {
    const binding = clickupIntegration({
      root,
      keys: integrationKeys().keys,
      baseUrl: standIn.url,
      allowLoopbackBaseUrl: true,
      now: () => NOW,
      changed: () => {},
    });
    return (build: "before" | "now") => {
      const three: IntegrationActionSpec[] = (
        [
          ["read", "reads"],
          ["change", "changes"],
          ["comment", "sends"],
        ] as const
      ).map(([name, effect]) => ({
        name,
        label: name,
        effect,
        description: SHIPPED[name],
        input: binding.connections()[0]?.actions[0]?.input ?? ({} as never),
      }));
      const before: IntegrationBinding = {
        ...binding,
        connections: () =>
          binding.connections().map(({ splits: _splits, ...row }) => ({ ...row, actions: three })),
      };
      return new IntegrationsService({
        bindings: [build === "now" ? binding : before],
        store: new IntegrationSettingsStore(root),
        now: () => NOW,
      });
    };
  }
  const rulesOf = (service: IntegrationsService) => {
    const actions =
      service.view().integrations.find((row) => row.kind === "clickup")?.actions ?? [];
    return (which: (action: (typeof actions)[number]) => boolean) =>
      new Set(actions.filter(which).map((action) => action.rule));
  };

  it("holds under the words the old actions were shipped with", () => {
    // sha256 of each description in the last build that had it: a kept Always allowed is found by them.
    const digest = (words: string) => createHash("sha256").update(words).digest("hex");
    expect({
      read: digest(JSON.stringify([SHIPPED.read, "reads"])),
      change: digest(JSON.stringify([SHIPPED.change, "changes"])),
      comment: digest(JSON.stringify([SHIPPED.comment, "sends"])),
    }).toEqual({
      read: "9cea5dd643fcedb85340ba4b8cc128c6f8755eab57526d67852ded6ac81971a3",
      change: "bbd00db15b0c1eb1489fe09a3ab2b7403b8eb5385e7baf0872ee51fdeef4c78e",
      comment: "13b1d5a2c97b71181a125078c8993cac335db55a6b8c80541432643ac6aa4d78",
    });
  });

  it("carries Always allowed on read to every read, and nothing to a change, a send or a delete", async () => {
    const start = apps();
    const before = start("before");
    await before.clickup.connect(Buffer.from(TOKEN));
    for (const action of ["read", "change", "comment"]) before.setRule("clickup-42", action, true);
    const rules = rulesOf(start("now"));
    expect(rules((action) => action.effect === "reads")).toEqual(new Set(["allow"]));
    expect(rules((action) => action.effect !== "reads" && !action.startsOff)).toEqual(
      new Set(["ask"]),
    );
    expect(rules((action) => action.startsOff === true)).toEqual(new Set(["never"]));
  });

  it("carries Off to every action the old name covered", async () => {
    const start = apps();
    const before = start("before");
    await before.clickup.connect(Buffer.from(TOKEN));
    before.configure("clickup-42", { actions: { change: false, comment: false } });
    const rules = rulesOf(start("now"));
    expect(rules((action) => action.effect === "reads")).toEqual(new Set(["ask"]));
    expect(rules((action) => action.effect === "changes")).toEqual(new Set(["never"]));
    // `comment` posted on a task or a List and in chat; it never took a view's comment or an assignment.
    expect(
      rules((action) => ["comment_on_task", "send_channel_message"].includes(action.name)),
    ).toEqual(new Set(["never"]));
  });
});
