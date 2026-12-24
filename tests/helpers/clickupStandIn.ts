import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand-in for ClickUp over HTTP, its answers shaped as ClickUp's published
 * API gives them, for the unit tests (`connectedClickUp.ts`) and the running
 * app's journey alike. No request of a test leaves this computer.
 */

export const TOKEN = "pk_invented_stand_in_token";
export const NOW = Date.UTC(2026, 11, 18, 9, 0, 0);

/** One small workspace; every id a test names is one of these. */
export const WORKSPACE = "42";
export const SPACE = "60";
export const FOLDER = "70";
export const LIST = "901";
export const LIST_TWO = "902";
export const TASK = "86c1task1";
export const TASK_TWO = "86c1task2";
export const CHECKLIST = "b8a8-checklist";
export const ITEM = "b8a8-item";
export const COMMENT = "90100001";
export const COMMENT_BY_KIM = "90100002";
export const VIEW = "3c-901-1";
export const DOC = "8cdu-22";
export const PAGE = "8cdu-122";
export const CHANNEL = "4-42-8";
export const MESSAGE = "80140000000001";
export const MESSAGE_BY_KIM = "80140000000002";
export const FIELD_STAGE = "f0d1-stage";
export const FIELD_LABELS = "f0d1-labels";

export const SAM = { id: 7, username: "Sam", email: "sam@example.com" };
export const KIM = { id: 8, username: "Kim", email: "kim@example.com" };

const STATUSES = [
  { status: "done", orderindex: 2, type: "closed" },
  { status: "to do", orderindex: 0, type: "open" },
  { status: "in review", orderindex: 1, type: "custom" },
];

/** The two choice fields of the List; ClickUp gives a chosen drop-down option as its position. */
export const STAGE = {
  id: FIELD_STAGE,
  name: "Stage",
  type: "drop_down",
  type_config: {
    options: [
      { id: "opt-draft", name: "Draft", orderindex: 0 },
      { id: "opt-live", name: "Live", orderindex: 1 },
    ],
  },
};
export const LABELS = {
  id: FIELD_LABELS,
  name: "Channels",
  type: "labels",
  type_config: {
    options: [
      { id: "lab-web", label: "Web" },
      { id: "lab-mail", label: "Mail" },
    ],
  },
};

export function task(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    custom_id: null,
    custom_item_id: 0,
    name: "Write the launch page",
    text_content: "First draft",
    description: "First draft",
    status: { status: "in review", type: "custom", orderindex: 1 },
    archived: false,
    creator: KIM,
    assignees: [SAM],
    watchers: [],
    checklists: [
      {
        id: CHECKLIST,
        name: "Before launch",
        items: [{ id: ITEM, name: "Proofread", resolved: false, assignee: null, children: [] }],
      },
    ],
    tags: [{ name: "Launch", tag_fg: "#fff", tag_bg: "#000" }],
    parent: null,
    priority: { id: "2", priority: "high" },
    due_date: "1797940800000",
    start_date: null,
    date_created: "1797400000123",
    date_updated: "1797500000456",
    date_closed: null,
    points: null,
    time_estimate: 5400000,
    time_spent: 1800000,
    custom_fields: [
      { ...STAGE, value: 1 },
      { ...LABELS, value: ["lab-mail"] },
    ],
    dependencies: [
      { task_id: id, depends_on: "86c1first", type: 1 },
      { task_id: "86c1after", depends_on: id, type: 1 },
    ],
    linked_tasks: [{ task_id: id, link_id: "86c1linked" }],
    team_id: WORKSPACE,
    url: `https://app.clickup.com/t/${id}`,
    list: { id: LIST, name: "Launch", access: true },
    folder: { id: FOLDER, name: "Marketing", hidden: false, access: true },
    space: { id: SPACE },
    ...over,
  };
}

const list = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: "Launch",
  orderindex: 0,
  content: "",
  task_count: "3",
  archived: false,
  folder: { id: FOLDER, name: "Marketing", hidden: false, access: true },
  space: { id: SPACE, name: "Website", access: true },
  statuses: STATUSES,
  ...over,
});

export const comment = (id: string, user: typeof SAM, over: Record<string, unknown> = {}) => ({
  id,
  comment: [{ text: "Looks good" }],
  comment_text: "Looks good",
  user,
  resolved: false,
  assignee: null,
  group_assignee: null,
  reactions: [],
  date: "1797600000789",
  reply_count: 0,
  ...over,
});

export type Answer = unknown | ((seen: Seen) => Reply | unknown);
/** An answer with a status of its own, or a connection that closes with none. */
export class Reply {
  constructor(
    readonly status: number,
    readonly body: unknown = {},
    readonly headers: Record<string, string> = {},
  ) {}
}
export const NO_ANSWER = new Reply(0);

export type Seen = {
  method: string;
  /** The path after `/api`, with its query as ClickUp reads it. */
  line: string;
  auth?: string;
  body?: unknown;
  /** The file of an upload, and the form field that carried it. */
  file?: { field: string; name: string; type: string; text: string };
};

const spaces = [
  { id: SPACE, name: "Website", private: false, archived: false, statuses: STATUSES },
  { id: "61", name: "Accounting", private: true, archived: false, statuses: STATUSES },
];

/** What the stand-in answers by `METHOD /path`, the query left out; a write not named here answers `{}`. */
export const ANSWERS: Readonly<Record<string, Answer>> = {
  "GET /v2/user": { user: { ...SAM, timezone: "Europe/Amsterdam" } },
  "GET /v2/team": {
    teams: [{ id: WORKSPACE, name: "Acme", members: [{ user: SAM }, { user: KIM }] }],
  },
  [`GET /v2/team/${WORKSPACE}/space`]: (seen: Seen) =>
    seen.line.includes("archived=true")
      ? { spaces: [{ id: "69", name: "Old website", archived: true, statuses: [] }] }
      : { spaces },
  [`GET /v2/space/${SPACE}`]: { ...spaces[0], members: [{ user: SAM }] },
  [`GET /v2/space/${SPACE}/list`]: {
    lists: [list("903", { name: "Ideas", folder: { id: "71", name: "hidden", hidden: true } })],
  },
  [`GET /v2/space/${SPACE}/folder`]: {
    folders: [
      {
        id: FOLDER,
        name: "Marketing",
        hidden: false,
        lists: [list(LIST), list(LIST_TWO, { name: "Press", statuses: undefined })],
      },
    ],
  },
  "GET /v2/space/61/list": { lists: [] },
  "GET /v2/space/61/folder": { folders: [] },
  [`GET /v2/folder/${FOLDER}`]: { id: FOLDER, name: "Marketing", lists: [list(LIST)] },
  [`GET /v2/folder/${FOLDER}/list`]: { lists: [list(LIST)] },
  [`GET /v2/list/${LIST}`]: list(LIST, { markdown_content: "For the **launch**" }),
  [`GET /v2/list/${LIST_TWO}`]: list(LIST_TWO, { name: "Press" }),
  [`GET /v2/list/${LIST}/field`]: { fields: [STAGE, LABELS] },
  [`GET /v2/folder/${FOLDER}/field`]: { fields: [STAGE] },
  [`GET /v2/space/${SPACE}/field`]: { fields: [LABELS] },
  [`GET /v2/team/${WORKSPACE}/field`]: { fields: [] },
  [`GET /v2/space/${SPACE}/tag`]: { tags: [{ name: "Launch" }, { name: "Urgent" }] },
  [`GET /v2/team/${WORKSPACE}/custom_item`]: { custom_items: [{ id: 1001, name: "Bug" }] },
  [`GET /v2/team/${WORKSPACE}/taskTemplate`]: { templates: [{ id: "t-1", name: "Release" }] },
  [`GET /v2/task/${TASK}/member`]: { members: [SAM] },
  [`GET /v2/list/${LIST}/member`]: { members: [SAM, KIM] },
  [`GET /v2/list/${LIST}/task`]: { tasks: [task(TASK)], last_page: true },
  [`GET /v2/team/${WORKSPACE}/task`]: { tasks: [task(TASK)], last_page: true },
  // ClickUp shows a task's Markdown only when asked.
  [`GET /v2/task/${TASK}`]: (seen: Seen) =>
    task(TASK, {
      subtasks: [],
      ...(seen.line.includes("include_markdown_description=true")
        ? { markdown_description: "First **draft**" }
        : {}),
    }),
  [`GET /v2/task/${TASK_TWO}`]: task(TASK_TWO, { name: "Press kit", tags: [], subtasks: [] }),
  // A task's own id is what a custom id is answered with, and what a write names.
  "GET /v2/task/DEV-12": task(TASK, { custom_id: "DEV-12", subtasks: [] }),
  [`GET /v2/task/${TASK}/time_in_status`]: {
    current_status: { status: "in review", total_time: { by_minute: 90, since: "1797500000456" } },
    status_history: [],
  },
  [`GET /v3/workspaces/${WORKSPACE}/tasks/${TASK}/lists`]: { data: [{ id: LIST }] },
  [`GET /v3/workspaces/${WORKSPACE}/tasks/${TASK}/tags`]: { data: [{ name: "Launch" }] },
  [`GET /v2/task/${TASK}/comment`]: {
    comments: [comment(COMMENT_BY_KIM, KIM), comment(COMMENT, SAM)],
  },
  [`GET /v2/list/${LIST}/comment`]: { comments: [comment("90100011", SAM)] },
  [`GET /v2/view/${VIEW}/comment`]: { comments: [comment("90100021", SAM)] },
  [`GET /v2/comment/${COMMENT}/reply`]: { comments: [comment("90100099", KIM)] },
  [`GET /v2/team/${WORKSPACE}/time_entries`]: { data: [{ id: "4001", duration: "3600000" }] },
  [`GET /v2/team/${WORKSPACE}/time_entries/4001`]: { data: { id: "4001" } },
  [`GET /v2/team/${WORKSPACE}/time_entries/current`]: { data: null },
  [`GET /v2/team/${WORKSPACE}/view`]: { views: [] },
  [`GET /v2/space/${SPACE}/view`]: { views: [] },
  [`GET /v2/folder/${FOLDER}/view`]: { views: [] },
  [`GET /v2/list/${LIST}/view`]: { views: [{ id: VIEW, name: "Board", type: "board" }] },
  [`GET /v2/view/${VIEW}`]: { view: { id: VIEW, name: "Board", type: "board" } },
  [`GET /v2/view/${VIEW}/task`]: { tasks: [task(TASK)], last_page: true },
  [`GET /v2/team/${WORKSPACE}/goal`]: { goals: [{ id: "g-1", name: "Launch" }], folders: [] },
  "GET /v2/goal/g-1": { goal: { id: "g-1", name: "Launch", team_id: WORKSPACE } },
  [`GET /v3/workspaces/${WORKSPACE}/docs`]: { docs: [{ id: DOC, name: "Handbook" }] },
  [`GET /v3/workspaces/${WORKSPACE}/docs/${DOC}`]: { id: DOC, name: "Handbook" },
  [`GET /v3/workspaces/${WORKSPACE}/docs/${DOC}/page_listing`]: [
    { id: PAGE, name: "Start", pages: [] },
  ],
  [`GET /v3/workspaces/${WORKSPACE}/docs/${DOC}/pages`]: [
    { id: PAGE, name: "Start", content: "# Hi" },
  ],
  [`GET /v3/workspaces/${WORKSPACE}/docs/${DOC}/pages/${PAGE}`]: { id: PAGE, content: "# Hi" },
  [`GET /v3/workspaces/${WORKSPACE}/chat/channels`]: { data: [{ id: CHANNEL, name: "team" }] },
  [`GET /v3/workspaces/${WORKSPACE}/chat/channels/${CHANNEL}`]: { data: { id: CHANNEL } },
  [`GET /v3/workspaces/${WORKSPACE}/chat/channels/${CHANNEL}/members`]: { data: [SAM, KIM] },
  [`GET /v3/workspaces/${WORKSPACE}/chat/channels/${CHANNEL}/messages`]: {
    data: [{ id: MESSAGE }],
  },
  [`GET /v3/workspaces/${WORKSPACE}/chat/messages/${MESSAGE}`]: {
    data: { id: MESSAGE, user_id: "7", content: "Lunch at 12?", date: 1797700000321 },
  },
  [`GET /v3/workspaces/${WORKSPACE}/chat/messages/${MESSAGE_BY_KIM}`]: {
    data: { id: MESSAGE_BY_KIM, user_id: "8", content: "Yes", date: 1797700000999 },
  },
  [`GET /v3/workspaces/${WORKSPACE}/chat/messages/${MESSAGE}/replies`]: { data: [] },
};

async function seenOf(req: IncomingMessage): Promise<Seen> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks);
  const url = new URL(req.url ?? "", "http://127.0.0.1");
  const query = [...url.searchParams].map(([name, value]) => `${name}=${value}`).join("&");
  const seen: Seen = {
    method: req.method ?? "",
    line: `${req.method} ${url.pathname.replace(/^\/api/, "")}${query ? `?${query}` : ""}`,
    ...(req.headers.authorization ? { auth: req.headers.authorization } : {}),
  };
  const type = req.headers["content-type"] ?? "";
  if (type.startsWith("multipart/form-data")) {
    const form = await new Response(new Uint8Array(raw), {
      headers: { "content-type": type },
    }).formData();
    for (const [field, value] of form)
      if (value instanceof File)
        seen.file = { field, name: value.name, type: value.type, text: await value.text() };
  } else if (raw.length > 0) seen.body = JSON.parse(raw.toString("utf8"));
  return seen;
}

export type ClickUpStandIn = {
  url: string;
  /** Every request so far; `forget` empties it. */
  seen: Seen[];
  /** Another answer than `ANSWERS` gives, by the same key. */
  answers: Record<string, Answer>;
  close(): Promise<void>;
};

export async function clickUpStandIn(): Promise<ClickUpStandIn> {
  const seen: Seen[] = [];
  const answers: Record<string, Answer> = {};
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const asked = await seenOf(req);
    seen.push(asked);
    const key = asked.line.split("?")[0] as string;
    // An attachment's address takes no token; every API route does.
    const open = key.startsWith("GET /files/");
    let answer = answers[key] ?? ANSWERS[key];
    if (typeof answer === "function") answer = (answer as (seen: Seen) => unknown)(asked);
    if (!open && asked.auth !== TOKEN)
      answer = new Reply(401, { err: "Token invalid", ECODE: "OAUTH_019" });
    else if (answer === undefined)
      answer =
        asked.method === "GET" ? new Reply(404, { err: "Not found", ECODE: "ITEM_013" }) : {};
    const reply = answer instanceof Reply ? answer : new Reply(200, answer);
    if (reply.status === 0) return req.socket.destroy();
    res.writeHead(reply.status, { "Content-Type": "application/json", ...reply.headers });
    res.end(Buffer.isBuffer(reply.body) ? reply.body : JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    answers,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
