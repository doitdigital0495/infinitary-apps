import { z } from "zod";
import type { IntegrationSplit } from "../../binding";
import type { ClickUpAction } from "./action";
import { type Json, record } from "./facts";
import { type ClickUpMatch, matchClickUpRoute } from "./routes";

/**
 * The three broad actions a ClickUp row had, `read`, `change` and `comment`,
 * as names that still work (docs/integrations.md, "Splitting an action").
 * Each took a route, so a route with its body names the one action meant.
 */

/**
 * The words each was shipped with, which a kept Always allowed was given
 * under (`actionSignature`). They are the past: never reword them.
 */
export const SHIPPED = {
  read: "Read ClickUp with a GET: tasks, views and their tasks, Lists, folders, Spaces, custom fields, comments, time entries, Docs, chat, members. Give path (after /api) and optional query. ClickUp ids are in the path; this row's workspace id is in its about line. Routes: GET /v2/user; GET /v2/team; GET /v2/team/{team}/space; GET /v2/space/{space}; GET /v2/space/{space}/folder; GET /v2/folder/{folder}; GET /v2/folder/{folder}/list; GET /v2/space/{space}/list; GET /v2/list/{list}; GET /v2/list/{list}/task; GET /v2/task/{task}; GET /v2/team/{team}/task; GET /v2/task/{task}/time_in_status; GET /v2/team/{team}/view; GET /v2/space/{space}/view; GET /v2/folder/{folder}/view; GET /v2/list/{list}/view; GET /v2/view/{view}; GET /v2/view/{view}/task; GET /v2/list/{list}/field; GET /v2/folder/{folder}/field; GET /v2/space/{space}/field; GET /v2/team/{team}/field; GET /v2/space/{space}/tag; GET /v2/task/{task}/member; GET /v2/list/{list}/member; GET /v2/task/{task}/comment; GET /v2/list/{list}/comment; GET /v2/view/{view}/comment; GET /v2/comment/{comment}/reply; GET /v2/team/{team}/time_entries; GET /v2/team/{team}/time_entries/current; GET /v2/team/{team}/time_entries/{entry}; GET /v3/workspaces/{workspace}/docs; GET /v3/workspaces/{workspace}/docs/{doc}; GET /v3/workspaces/{workspace}/docs/{doc}/page_listing; GET /v3/workspaces/{workspace}/docs/{doc}/pages; GET /v3/workspaces/{workspace}/docs/{doc}/pages/{page}; GET /v3/workspaces/{workspace}/chat/channels; GET /v3/workspaces/{workspace}/chat/channels/{channel}; GET /v3/workspaces/{workspace}/chat/channels/{channel}/members; GET /v3/workspaces/{workspace}/chat/channels/{channel}/messages; GET /v3/workspaces/{workspace}/chat/messages/{message}/replies; GET /v3/workspaces/{workspace}/tasks/{task}/lists; GET /v3/workspaces/{workspace}/tasks/{task}/tags. A rate limit (429) is waited out up to twice.",
  change:
    'Change ClickUp: create and update a task (archive with {"archived": true}), set or clear a custom field, add or remove a tag, move a task, update a List, add or edit time entries and Doc pages. Give method, path, body and, on a task route, list_id. Nothing deletes a task, List, comment or Doc. Routes: POST /v2/list/{list}/task; PUT /v2/task/{task}; POST /v2/task/{task}/field/{field}; DELETE /v2/task/{task}/field/{field}; POST /v2/task/{task}/tag/{tag}; DELETE /v2/task/{task}/tag/{tag}; PUT /v3/workspaces/{workspace}/tasks/{task}/home_list/{target}; PUT /v2/list/{list}; POST /v2/team/{team}/time_entries; PUT /v2/team/{team}/time_entries/{entry}; POST /v2/team/{team}/time_entries/start; POST /v2/team/{team}/time_entries/stop; POST /v3/workspaces/{workspace}/docs/{doc}/pages; PUT /v3/workspaces/{workspace}/docs/{doc}/pages/{page}. A rate limit is never retried; call again.',
  comment:
    'Post a comment on a task or List, or a chat message, as the person; it can notify people. Give path, body ({"comment_text": "..."} for a comment, {"content": "...", "type": "message"} for chat) and, on a task route, list_id. Routes: POST /v2/task/{task}/comment; POST /v2/list/{list}/comment; POST /v3/workspaces/{workspace}/chat/channels/{channel}/messages; POST /v3/workspaces/{workspace}/chat/messages/{message}/replies. A rate limit is never retried; call again.',
} as const;

type Meant = { action: string; input: Json };
type Refused = { refused: string };

const oldInput = z.strictObject({
  method: z.enum(["POST", "PUT", "DELETE"]).optional(),
  path: z.string().min(1).max(300),
  query: z.record(z.string(), z.unknown()).optional(),
  body: z.record(z.string(), z.unknown()).optional(),
  list_id: z.string().optional(),
});

/** What each id in an old path is called in the new inputs. */
const FIELD_OF: Record<string, string> = {
  space: "space_id",
  folder: "folder_id",
  list: "list_id",
  task: "task_id",
  view: "view_id",
  comment: "comment_id",
  entry: "entry_id",
  doc: "doc_id",
  page: "page_id",
  channel: "channel_id",
  message: "message_id",
  field: "field_id",
  tag: "tag",
  target: "to_list_id",
};

const V3 = "/v3/workspaces/{workspace}";
/**
 * The read each old route is, with what makes it answer as it did: `full`
 * is ClickUp's own answer, and a switch the new action turns on by itself
 * stays as the old call had it.
 */
const READS: Record<string, [action: string, before?: Json]> = {
  "/v2/user": ["get_current_user"],
  "/v2/team": ["list_workspaces"],
  "/v2/team/{team}/space": ["list_spaces"],
  "/v2/space/{space}": ["get_space"],
  "/v2/space/{space}/folder": ["list_folders"],
  "/v2/folder/{folder}": ["get_folder"],
  "/v2/folder/{folder}/list": ["list_lists"],
  "/v2/space/{space}/list": ["list_lists"],
  "/v2/list/{list}": [
    "get_list",
    { include_markdown_description: false, include_space_tags: false },
  ],
  "/v2/list/{list}/task": ["list_tasks", { detail: "full" }],
  "/v2/task/{task}": [
    "get_task",
    { detail: "full", include_subtasks: false, include_markdown_description: false },
  ],
  "/v2/team/{team}/task": ["filter_tasks", { detail: "full" }],
  "/v2/task/{task}/time_in_status": ["get_time_in_status"],
  "/v2/team/{team}/view": ["list_views"],
  "/v2/space/{space}/view": ["list_views"],
  "/v2/folder/{folder}/view": ["list_views"],
  "/v2/list/{list}/view": ["list_views"],
  "/v2/view/{view}": ["get_view"],
  "/v2/view/{view}/task": ["list_view_tasks", { detail: "full" }],
  "/v2/list/{list}/field": ["list_custom_fields"],
  "/v2/folder/{folder}/field": ["list_custom_fields"],
  "/v2/space/{space}/field": ["list_custom_fields"],
  "/v2/team/{team}/field": ["list_custom_fields"],
  "/v2/space/{space}/tag": ["list_space_tags"],
  "/v2/task/{task}/member": ["list_task_members"],
  "/v2/list/{list}/member": ["list_list_members"],
  "/v2/task/{task}/comment": ["list_task_comments", { detail: "full" }],
  "/v2/list/{list}/comment": ["list_list_comments", { detail: "full" }],
  "/v2/view/{view}/comment": ["list_view_comments", { detail: "full" }],
  "/v2/comment/{comment}/reply": ["list_comment_replies", { detail: "full" }],
  "/v2/team/{team}/time_entries": ["list_time_entries", { include_location_names: false }],
  "/v2/team/{team}/time_entries/current": ["get_running_timer"],
  "/v2/team/{team}/time_entries/{entry}": ["get_time_entry"],
  [`${V3}/docs`]: ["list_docs"],
  [`${V3}/docs/{doc}`]: ["get_doc"],
  [`${V3}/docs/{doc}/page_listing`]: ["list_doc_pages"],
  [`${V3}/docs/{doc}/pages`]: ["read_doc_pages"],
  [`${V3}/docs/{doc}/pages/{page}`]: ["read_doc_page"],
  [`${V3}/chat/channels`]: ["list_channels"],
  [`${V3}/chat/channels/{channel}`]: ["get_channel"],
  [`${V3}/chat/channels/{channel}/members`]: ["list_channel_members"],
  [`${V3}/chat/channels/{channel}/messages`]: ["list_channel_messages"],
  [`${V3}/chat/messages/{message}/replies`]: ["list_message_replies"],
  [`${V3}/tasks/{task}/lists`]: ["list_task_lists"],
  [`${V3}/tasks/{task}/tags`]: ["list_task_tags"],
};

/** The action each field of a body belongs to; a body whose fields belong to several is several calls. */
const TASK_FIELDS: Record<string, string> = {
  name: "rename_task",
  description: "set_task_description",
  markdown_content: "set_task_description",
  status: "set_task_status",
  priority: "set_task_priority",
  assignees: "set_task_assignees",
  group_assignees: "set_task_assignees",
  watchers: "set_task_assignees",
  start_date: "set_task_start_date",
  start_date_time: "set_task_start_date",
  due_date: "set_task_due_date",
  due_date_time: "set_task_due_date",
  time_estimate: "set_task_time_estimate",
  points: "set_task_time_estimate",
  custom_item_id: "set_task_type",
  parent: "set_task_parent",
  archived: "archive_task",
};
const LIST_FIELDS: Record<string, string> = {
  name: "rename_list",
  content: "update_list_description",
  markdown_content: "update_list_description",
  due_date: "set_list_details",
  due_date_time: "set_list_details",
  priority: "set_list_details",
  assignee: "set_list_details",
  status: "set_list_details",
  unset_status: "set_list_details",
};

const renamed = (input: Json, from: string, to: string): Json => {
  const { [from]: value, ...rest } = input;
  return value === undefined ? input : { [to]: value, ...rest };
};
const without = (input: Json, name: string): Json => {
  const { [name]: _gone, ...rest } = input;
  return rest;
};

/** ClickUp's older name for a description in Markdown, and its rule that Markdown wins over plain text. */
const described = (body: Json): Json => {
  const known = renamed(body, "markdown_description", "markdown_content");
  return known.markdown_content === undefined ? known : without(known, "description");
};

function byField(body: Json, actions: Record<string, string>, what: string): string | Refused {
  const names = Object.keys(body);
  const unknown = names.filter((name) => actions[name] === undefined);
  if (unknown.length > 0)
    // i18n-exempt: refusal served to the model
    return { refused: `No action changes a ${what}'s ${unknown.join(", ")}.` };
  const meant = [...new Set(names.map((name) => actions[name] as string))];
  if (meant.length === 1) return meant[0] as string;
  return {
    refused:
      meant.length === 0
        ? // i18n-exempt: refusal served to the model
          `The body names nothing to change on the ${what}.`
        : // i18n-exempt: refusal served to the model
          `This body is several changes, and each is asked by itself: call ${meant.join(", ")}.`,
  };
}

const people = (value: unknown, add: string, remove: string): Json => {
  const { add: added, rem } = record(value);
  const some = (list: unknown) => Array.isArray(list) && list.length > 0;
  return { ...(some(added) ? { [add]: added } : {}), ...(some(rem) ? { [remove]: rem } : {}) };
};

function taskChange(body: Json): Meant | Refused {
  const action = byField(body, TASK_FIELDS, "task");
  if (typeof action !== "string") return action;
  if (action === "archive_task")
    return { action: body.archived === false ? "unarchive_task" : "archive_task", input: {} };
  if (action === "set_task_assignees")
    return {
      action,
      input: {
        ...people(body.assignees, "add", "remove"),
        ...people(body.group_assignees, "add_groups", "remove_groups"),
        ...people(body.watchers, "add_watchers", "remove_watchers"),
      },
    };
  return { action, input: body };
}

const timed = (body: Json): Json => {
  const known = renamed(renamed(body, "tid", "task_id"), "stop", "end");
  // ClickUp works from start and end when both are there, whatever the duration says.
  return known.end === undefined ? known : without(known, "duration");
};

function pageChange(body: Json): Meant {
  const names = Object.keys(body);
  const only = (...allowed: string[]) =>
    names.length > 0 && names.every((name) => allowed.includes(name));
  if (only("name", "sub_title")) return { action: "rename_doc_page", input: body };
  if (body.content_edit_mode === "append" && only("content", "content_format", "content_edit_mode"))
    return { action: "append_doc_page", input: without(body, "content_edit_mode") };
  return { action: "update_doc_page", input: body };
}

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length);

/** What an old change or comment means; `body` is its body with ClickUp's own names. */
function writeMeant(key: string, body: Json): Meant | Refused | undefined {
  switch (key) {
    case "POST /v2/list/{list}/task": {
      const input = { ...described(body), detail: "full" };
      return isEmpty(body.parent)
        ? { action: "create_task", input: without(input, "parent") }
        : { action: "create_subtask", input };
    }
    case "PUT /v2/task/{task}": {
      const meant = taskChange(described(body));
      return "refused" in meant ? meant : { ...meant, input: { ...meant.input, detail: "full" } };
    }
    case "POST /v2/task/{task}/field/{field}":
      return isEmpty(body.value)
        ? { action: "clear_custom_field", input: {} }
        : { action: "set_custom_field", input: body };
    case "DELETE /v2/task/{task}/field/{field}":
      return { action: "clear_custom_field", input: {} };
    case "POST /v2/task/{task}/tag/{tag}":
      return { action: "add_tag", input: {} };
    case "DELETE /v2/task/{task}/tag/{tag}":
      return { action: "remove_tag", input: {} };
    case `PUT ${V3}/tasks/{task}/home_list/{target}`:
      return { action: "move_task", input: body };
    case "PUT /v2/list/{list}": {
      const known = described(body);
      // i18n-exempt: served to the model
      const action = byField(known, LIST_FIELDS, "List");
      return typeof action === "string" ? { action, input: known } : action;
    }
    case "POST /v2/team/{team}/time_entries":
      return { action: "create_time_entry", input: timed(body) };
    case "PUT /v2/team/{team}/time_entries/{entry}":
      return { action: "update_time_entry", input: timed(body) };
    case "POST /v2/team/{team}/time_entries/start":
      return { action: "start_timer", input: timed(body) };
    case "POST /v2/team/{team}/time_entries/stop":
      return { action: "stop_timer", input: {} };
    case `POST ${V3}/docs/{doc}/pages`:
      return { action: "create_doc_page", input: body };
    case `PUT ${V3}/docs/{doc}/pages/{page}`:
      return pageChange(body);
    case "POST /v2/task/{task}/comment":
      return { action: "comment_on_task", input: body };
    case "POST /v2/list/{list}/comment":
      return { action: "comment_on_list", input: body };
    case `POST ${V3}/chat/channels/{channel}/messages`:
      return { action: "send_channel_message", input: body };
    case `POST ${V3}/chat/messages/{message}/replies`:
      return { action: "reply_to_channel_message", input: body };
  }
  return undefined;
}

/** `statuses[]` as the old query spelled a list, and a folder by the name ClickUp's query has for it. */
function oldQuery(query: Json, workspace: string): Json {
  const named = Object.fromEntries(
    Object.entries(query).map(([name, value]) => [name.replace(/\[\]$/, ""), value]),
  );
  const known = renamed(named, "project_ids", "folder_ids");
  return String(known.team_id) === workspace ? without(known, "team_id") : known;
}

/**
 * An old call sent what it had as text, as numbers or as single values,
 * and ClickUp read them alike; each is taken in the first form the new
 * field accepts, and as it is when none does, for the field to refuse.
 */
function fitted(field: z.ZodType, value: unknown): unknown {
  const text = typeof value === "string" ? value : undefined;
  const parsed = (): unknown[] => {
    try {
      return text === undefined ? [] : [JSON.parse(text)];
    } catch {
      return [];
    }
  };
  const single = [value, ...parsed(), String(value)];
  const each = Array.isArray(value)
    ? [
        value.map((item) => (typeof item === "string" && /^\d+$/.test(item) ? Number(item) : item)),
        value.map(String),
      ]
    : [...single.map((item) => [item]), ...(text?.includes(",") ? [text.split(",")] : [])];
  return [...single, ...each].find((form) => field.safeParse(form).success) ?? value;
}

function resolver(
  name: "read" | "change" | "comment",
  workspace: string,
  actions: readonly ClickUpAction[],
) {
  const oldMethod = (method: string | undefined) =>
    name === "read" ? "GET" : name === "comment" ? "POST" : (method ?? "");
  return (value: unknown): { action: string; input: unknown } | Refused => {
    const parsed = oldInput.safeParse(value);
    // i18n-exempt: refusal served to the model
    if (!parsed.success) return { refused: `Call one of them with its own input.` };
    const { path, query = {}, body = {}, list_id } = parsed.data;
    const method = oldMethod(parsed.data.method);
    const match = matchClickUpRoute(method, path);
    const key = match ? `${method} ${match.route.template}` : "";
    const [read, before] = (name === "read" && match && READS[match.route.template]) || [];
    const meant: Meant | Refused | undefined = read
      ? { action: read, input: { ...before, ...oldQuery(query, workspace) } }
      : name === "read" || !match || (name === "comment") !== SENDS.has(key)
        ? undefined
        : writeMeant(key, { ...oldQuery(query, workspace), ...body });
    // i18n-exempt: refusal served to the model
    if (!match || !meant) return { refused: `${method} ${path} is not a route ${name} took.` };
    if ("refused" in meant) return meant;
    const other = match.params.team ?? match.params.workspace;
    if (other !== undefined && other !== workspace)
      return {
        // i18n-exempt: refusal served to the model
        refused: `This row reads workspace ${workspace}; the path names ${other}. Use the row for that workspace, or its own id.`,
      };
    const fields = actions.find((one) => one.name === meant.action)?.fields ?? {};
    const input: Json = {
      ...meant.input,
      ...pathIds(match),
      ...(list_id !== undefined && fields.list_id ? { list_id } : {}),
    };
    const unknown = Object.keys(input).filter((one) => !fields[one]);
    if (unknown.length > 0)
      // i18n-exempt: refusal served to the model
      return {
        refused: `This call is ${meant.action}, which does not take ${unknown.join(", ")}.`,
      };
    return {
      action: meant.action,
      input: Object.fromEntries(
        Object.entries(input).map(([one, given]) => [one, fitted(fields[one] as z.ZodType, given)]),
      ),
    };
  };
}

// i18n-exempt: routes, not words
const SENDS = new Set([
  "POST /v2/task/{task}/comment",
  "POST /v2/list/{list}/comment",
  `POST ${V3}/chat/channels/{channel}/messages`,
  `POST ${V3}/chat/messages/{message}/replies`,
]);

/** The path's ids under their new names; a tag was written percent-encoded. */
function pathIds(match: ClickUpMatch): Json {
  return Object.fromEntries(
    Object.entries(match.params).flatMap(([name, value]) => {
      const field = FIELD_OF[name];
      if (!field) return [];
      return [[field, name === "tag" ? decoded(value) : value]];
    }),
  );
}
function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** `comment` posted on a task or a List and in chat, so those are what a choice made for it covers. */
const COMMENTS = [
  "comment_on_task",
  "reply_to_comment",
  "comment_on_list",
  "send_channel_message",
  "reply_to_channel_message",
];

export function clickupSplits(
  workspace: string,
  actions: readonly ClickUpAction[],
): IntegrationSplit[] {
  const named = (effect: ClickUpAction["effect"]) =>
    actions.filter((one) => one.effect === effect && !one.startsOff).map((one) => one.name);
  return [
    {
      name: "read",
      was: { descriptions: [SHIPPED.read], effect: "reads" },
      covers: named("reads"),
      resolve: resolver("read", workspace, actions),
    },
    {
      name: "change",
      was: { descriptions: [SHIPPED.change], effect: "changes" },
      covers: named("changes"),
      resolve: resolver("change", workspace, actions),
    },
    {
      name: "comment",
      was: { descriptions: [SHIPPED.comment], effect: "sends" },
      covers: COMMENTS,
      resolve: resolver("comment", workspace, actions),
    },
  ];
}
