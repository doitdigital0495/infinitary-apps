import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CHANNEL,
  CHECKLIST,
  COMMENT,
  comment,
  DOC,
  FIELD_STAGE,
  FOLDER,
  ITEM,
  LIST,
  LIST_TWO,
  MESSAGE,
  MESSAGE_BY_KIM,
  PAGE,
  Reply,
  SAM,
  SPACE,
  TASK,
  TASK_TWO,
  task,
  VIEW,
} from "../../../../../tests/helpers/clickupStandIn";
import {
  type ConnectedClickUp,
  connectedClickUp,
} from "../../../../../tests/helpers/connectedClickUp";
import { CLICKUP_ROUTES, matchClickUpRoute } from "./routes";

/**
 * The accepted plan's 113 named ClickUp actions: which there are, the rule
 * each starts with, and what each sends. The person asked for far more
 * detail than the three broad actions gave.
 */

/** The plan's list, typed from it: `asks` waits for a yes from the start and `off` until it is turned on. */
const PLAN: Record<string, { reads?: string; asks?: string; off?: string }> = {
  workspace: {
    reads:
      "get_current_user list_workspaces list_spaces get_space search_spaces list_folders get_folder list_lists list_workspace_lists get_list list_custom_fields list_space_tags list_task_types list_task_templates list_task_members list_list_members",
  },
  folders_lists: {
    asks: "create_folder rename_folder create_list rename_list update_list_description append_list_description set_list_details",
  },
  read_tasks: {
    reads:
      "search_tasks list_tasks filter_tasks get_task list_subtasks list_task_lists list_task_tags list_task_attachments save_task_attachment get_time_in_status",
  },
  create_tasks: {
    asks: "create_task create_subtask create_task_from_template move_task add_task_to_list remove_task_from_list set_task_parent archive_task unarchive_task attach_file_to_task",
  },
  task_fields: {
    asks: "rename_task set_task_description append_task_description set_task_status set_task_priority set_task_assignees set_task_start_date set_task_due_date set_task_time_estimate set_task_type set_custom_field clear_custom_field",
  },
  tags_links_checklists: {
    asks: "create_space_tag add_tag remove_tag add_dependency remove_dependency link_tasks unlink_tasks create_checklist rename_checklist add_checklist_item edit_checklist_item tick_checklist_item",
    off: "delete_checklist_item delete_checklist",
  },
  comments: {
    reads: "list_task_comments list_list_comments list_view_comments list_comment_replies",
    asks: "comment_on_task reply_to_comment comment_on_list comment_on_view assign_comment edit_comment resolve_comment",
  },
  time: {
    reads: "list_time_entries get_time_entry get_running_timer",
    asks: "create_time_entry update_time_entry start_timer stop_timer",
    off: "delete_time_entry",
  },
  views_goals: { reads: "list_views get_view list_view_tasks list_goals get_goal" },
  docs: {
    reads: "list_docs get_doc list_doc_pages read_doc_page read_doc_pages",
    asks: "create_doc create_doc_page update_doc_page append_doc_page rename_doc_page",
  },
  chat: {
    reads:
      "list_channels get_channel list_channel_members list_channel_messages list_message_replies",
    asks: "send_channel_message reply_to_channel_message open_direct_message react_to_message edit_chat_message",
  },
};
/** The actions the plan marks as speaking for the person, which other people may be told of. */
const SENDS =
  "comment_on_task reply_to_comment comment_on_list comment_on_view assign_comment send_channel_message reply_to_channel_message";
const names = (list: string | undefined) => list?.split(" ") ?? [];

const PLANNED_FILE = { name: "plan.pdf", text: "%PDF-1.4 the plan" };
/** sha256 of `%PDF-1.4 the plan`, as sha256sum prints it. */
const PLANNED_SHA = "371eafd1477d4c0ca79840d00516eecd672db3469a0efd423e4d11602c7c878a";

type Sent = string | [line: string, body: unknown];
type Case = { input: unknown; sent: Sent[]; given?: (clickup: ConnectedClickUp) => void };

const onTask = { task_id: TASK, list_id: LIST };
/** Each change of a task first reads it, to hold it to the List the person was asked about. */
const TASK_READ = `GET /v2/task/${TASK}`;
const DAY_24_NOON = Date.UTC(2026, 11, 24, 12);
const DAY_24 = Date.UTC(2026, 11, 24);
const V3 = "/v3/workspaces/42";
const PAGE_AT = `${V3}/docs/${DOC}/pages/${PAGE}`;
const ITEM_AT = `/v2/checklist/${CHECKLIST}/checklist_item/${ITEM}`;
const TIME = "/v2/team/42/time_entries";
const put = (body: unknown): Sent[] => [TASK_READ, [`PUT /v2/task/${TASK}`, body]];

const CASES: Record<string, Case[]> = {
  get_current_user: [{ input: {}, sent: ["GET /v2/user"] }],
  list_workspaces: [{ input: {}, sent: ["GET /v2/team"] }],
  list_spaces: [{ input: { archived: true }, sent: ["GET /v2/team/42/space?archived=true"] }],
  get_space: [{ input: { space_id: SPACE }, sent: ["GET /v2/space/60"] }],
  search_spaces: [
    {
      input: { query: "Websit" },
      sent: [
        "GET /v2/team/42/space?archived=false",
        "GET /v2/space/60/list?archived=false",
        "GET /v2/space/60/folder?archived=false",
        `GET ${V3}/docs?parent_id=60`,
      ],
    },
  ],
  list_folders: [
    {
      input: { space_id: SPACE, archived: false },
      sent: ["GET /v2/space/60/folder?archived=false"],
    },
  ],
  get_folder: [
    {
      input: { folder_id: FOLDER, include_subfolders: true },
      sent: ["GET /v2/folder/70?include_subfolders=true"],
    },
  ],
  list_lists: [
    { input: { folder_id: FOLDER }, sent: ["GET /v2/folder/70/list"] },
    { input: { space_id: SPACE }, sent: ["GET /v2/space/60/list"] },
  ],
  list_workspace_lists: [
    {
      input: {},
      sent: [
        "GET /v2/team/42/space?archived=false",
        "GET /v2/space/60/list?archived=false",
        "GET /v2/space/60/folder?archived=false",
        "GET /v2/space/61/list?archived=false",
        "GET /v2/space/61/folder?archived=false",
        // This List came without its statuses.
        "GET /v2/list/902",
      ],
    },
  ],
  get_list: [
    {
      input: { list_id: LIST },
      sent: ["GET /v2/list/901?include_markdown_description=true", "GET /v2/space/60/tag"],
    },
  ],
  list_custom_fields: [
    { input: { list_id: LIST }, sent: ["GET /v2/list/901/field"] },
    { input: { folder_id: FOLDER }, sent: ["GET /v2/folder/70/field"] },
    { input: { space_id: SPACE }, sent: ["GET /v2/space/60/field"] },
    { input: {}, sent: ["GET /v2/team/42/field"] },
  ],
  list_space_tags: [{ input: { space_id: SPACE }, sent: ["GET /v2/space/60/tag"] }],
  list_task_types: [{ input: {}, sent: ["GET /v2/team/42/custom_item"] }],
  list_task_templates: [{ input: {}, sent: ["GET /v2/team/42/taskTemplate?page=0"] }],
  list_task_members: [{ input: { task_id: TASK }, sent: [`GET /v2/task/${TASK}/member`] }],
  list_list_members: [{ input: { list_id: LIST }, sent: ["GET /v2/list/901/member"] }],

  create_folder: [
    {
      input: { space_id: SPACE, name: "Press", parent_folder_id: FOLDER },
      sent: [["POST /v2/space/60/folder", { name: "Press", parent_folder_id: "70" }]],
    },
  ],
  rename_folder: [
    { input: { folder_id: FOLDER, name: "PR" }, sent: [["PUT /v2/folder/70", { name: "PR" }]] },
  ],
  create_list: [
    {
      input: { folder_id: FOLDER, name: "Q1", due_date: "2026-12-24", priority: 2 },
      sent: [
        [
          "POST /v2/folder/70/list",
          { name: "Q1", priority: 2, due_date: DAY_24_NOON, due_date_time: false },
        ],
      ],
    },
    {
      input: { space_id: SPACE, name: "Q1", markdown_content: "**Plan**" },
      sent: [["POST /v2/space/60/list", { name: "Q1", markdown_content: "**Plan**" }]],
    },
  ],
  rename_list: [
    { input: { list_id: LIST, name: "Go" }, sent: [["PUT /v2/list/901", { name: "Go" }]] },
  ],
  update_list_description: [
    {
      input: { list_id: LIST, markdown_content: "New" },
      sent: [["PUT /v2/list/901", { markdown_content: "New" }]],
    },
  ],
  append_list_description: [
    {
      // This List has no description yet.
      input: { list_id: LIST_TWO, markdown_content: "Moved to May", dated: false },
      sent: [
        "GET /v2/list/902?include_markdown_description=true",
        ["PUT /v2/list/902", { markdown_content: "Moved to May" }],
      ],
    },
    {
      input: { list_id: LIST, markdown_content: "Moved to May" },
      sent: [
        "GET /v2/list/901?include_markdown_description=true",
        [
          "PUT /v2/list/901",
          {
            markdown_content: "For the **launch**\n\n---\n**Edit (2026-12-18):** Moved to May",
          },
        ],
      ],
    },
  ],
  set_list_details: [
    {
      input: { list_id: LIST, due_date: null, assignee: 8, unset_status: true },
      sent: [["PUT /v2/list/901", { assignee: 8, unset_status: true, due_date: null }]],
    },
  ],

  search_tasks: [
    {
      input: { query: "launch", list_ids: [LIST], statuses: ["in review"] },
      sent: [0, 1, 2, 3, 4].map(
        (page) =>
          `GET /v2/team/42/task?order_by=updated&subtasks=true&list_ids[]=901&statuses[]=in review&page=${page}`,
      ),
    },
  ],
  list_tasks: [
    {
      input: {
        list_id: LIST,
        page: 1,
        statuses: ["to do", "in review"],
        due_date_gt: "2026-12-24",
        due_date_lt: "2026-12-24",
        custom_fields: [{ field_id: FIELD_STAGE, operator: "=", value: "opt-live" }],
      },
      // After a day is after its last millisecond, before it is before its first.
      sent: [
        `GET /v2/list/901/task?page=1&statuses[]=to do&statuses[]=in review&due_date_gt=${DAY_24 + 24 * 3_600_000 - 1}&due_date_lt=${DAY_24}&custom_fields=[{"field_id":"${FIELD_STAGE}","operator":"=","value":"opt-live"}]`,
      ],
    },
  ],
  filter_tasks: [
    {
      input: { folder_ids: [FOLDER], tags: ["Launch"], include_closed: true },
      sent: ["GET /v2/team/42/task?include_closed=true&tags[]=Launch&project_ids[]=70"],
    },
  ],
  get_task: [
    {
      input: { task_id: TASK, comments: 1 },
      sent: [
        `GET /v2/task/${TASK}?include_subtasks=true&include_markdown_description=true`,
        `GET /v2/task/${TASK}/comment`,
      ],
    },
    {
      input: { task_id: "DEV-12", custom_task_ids: true, include_subtasks: false },
      sent: [
        "GET /v2/task/DEV-12?include_subtasks=false&include_markdown_description=true&custom_task_ids=true&team_id=42",
      ],
    },
  ],
  list_subtasks: [
    { input: { task_id: TASK }, sent: [`GET /v2/task/${TASK}?include_subtasks=true`] },
    {
      input: { task_id: TASK },
      given: (clickup) => {
        clickup.answers[`GET /v2/task/${TASK}`] = task(TASK);
        clickup.answers["GET /v2/team/42/task"] = { tasks: [task("86c1sub1", { parent: TASK })] };
      },
      sent: [
        `GET /v2/task/${TASK}?include_subtasks=true`,
        `GET /v2/team/42/task?parent=${TASK}&subtasks=true&include_closed=true&page=0`,
      ],
    },
  ],
  list_task_lists: [
    { input: { task_id: TASK, limit: 10 }, sent: [`GET ${V3}/tasks/${TASK}/lists?limit=10`] },
  ],
  list_task_tags: [{ input: { task_id: TASK }, sent: [`GET ${V3}/tasks/${TASK}/tags`] }],
  list_task_attachments: [
    {
      input: { task_id: "DEV-12", custom_task_ids: true },
      sent: ["GET /v2/task/DEV-12?custom_task_ids=true&team_id=42"],
    },
  ],
  save_task_attachment: [
    {
      input: { task_id: TASK, attachment_id: "a-1.pdf" },
      given: (clickup) => {
        clickup.answers[`GET /v2/task/${TASK}`] = task(TASK, {
          attachments: [{ id: "a-1.pdf", title: "a.pdf", url: `${clickup.url}/files/a-1.pdf` }],
        });
        clickup.answers["GET /files/a-1.pdf"] = new Reply(200, Buffer.from("pdf"));
      },
      sent: [TASK_READ, "GET /files/a-1.pdf"],
    },
  ],
  get_time_in_status: [{ input: { task_id: TASK }, sent: [`GET /v2/task/${TASK}/time_in_status`] }],

  create_task: [
    {
      input: {
        list_id: LIST,
        name: "Call the printer",
        assignees: [7],
        priority: null,
        due_date: "2026-12-24T09:30:00+01:00",
        time_estimate_hours: 1.5,
        custom_fields: [{ id: FIELD_STAGE, value: "opt-live" }],
      },
      sent: [
        [
          "POST /v2/list/901/task",
          {
            name: "Call the printer",
            assignees: [7],
            priority: null,
            due_date: Date.UTC(2026, 11, 24, 8, 30),
            due_date_time: true,
            time_estimate: 5_400_000,
            custom_fields: [{ id: FIELD_STAGE, value: "opt-live" }],
          },
        ],
      ],
    },
  ],
  create_subtask: [
    {
      input: { list_id: LIST, parent: TASK, name: "Pick the paper" },
      sent: [TASK_READ, ["POST /v2/list/901/task", { name: "Pick the paper", parent: TASK }]],
    },
  ],
  create_task_from_template: [
    {
      input: { list_id: LIST, template_id: "t-1", name: "May release" },
      sent: [["POST /v2/list/901/taskTemplate/t-1", { name: "May release" }]],
    },
  ],
  move_task: [
    {
      input: {
        ...onTask,
        to_list_id: LIST_TWO,
        status_mappings: [{ source_status: "in review", destination_status: "to do" }],
      },
      sent: [
        TASK_READ,
        [
          `PUT ${V3}/tasks/${TASK}/home_list/902`,
          { status_mappings: [{ source_status: "in review", destination_status: "to do" }] },
        ],
        TASK_READ,
      ],
    },
  ],
  add_task_to_list: [
    {
      input: { ...onTask, to_list_id: LIST_TWO },
      sent: [TASK_READ, `POST /v2/list/902/task/${TASK}`],
    },
  ],
  remove_task_from_list: [
    {
      input: { ...onTask, from_list_id: LIST_TWO },
      sent: [TASK_READ, `DELETE /v2/list/902/task/${TASK}`],
    },
  ],
  set_task_parent: [{ input: { ...onTask, parent: TASK_TWO }, sent: put({ parent: TASK_TWO }) }],
  archive_task: [{ input: onTask, sent: put({ archived: true }) }],
  unarchive_task: [{ input: onTask, sent: put({ archived: false }) }],
  attach_file_to_task: [
    {
      input: { ...onTask, path: "/work/plan.pdf", sha256: PLANNED_SHA },
      sent: [TASK_READ, `POST /v2/task/${TASK}/attachment`],
    },
  ],

  rename_task: [{ input: { ...onTask, name: "Go live" }, sent: put({ name: "Go live" }) }],
  set_task_description: [
    {
      input: { ...onTask, markdown_content: "# Plan" },
      sent: put({ markdown_content: "# Plan" }),
    },
    { input: { ...onTask, description: " " }, sent: put({ description: " " }) },
  ],
  append_task_description: [
    {
      input: { ...onTask, markdown_content: "Call Kim" },
      sent: [
        `GET /v2/task/${TASK}?include_markdown_description=true`,
        [
          `PUT /v2/task/${TASK}`,
          { markdown_content: "First **draft**\n\n---\n**Edit (2026-12-18):** Call Kim" },
        ],
      ],
    },
    {
      input: { ...onTask, markdown_content: "Call Kim", dated: false },
      sent: [
        `GET /v2/task/${TASK}?include_markdown_description=true`,
        [`PUT /v2/task/${TASK}`, { markdown_content: "First **draft**\n\nCall Kim" }],
      ],
    },
  ],
  set_task_status: [{ input: { ...onTask, status: "done" }, sent: put({ status: "done" }) }],
  set_task_priority: [{ input: { ...onTask, priority: null }, sent: put({ priority: null }) }],
  set_task_assignees: [
    {
      input: { ...onTask, add: [8], remove_watchers: [7] },
      sent: put({ assignees: { add: [8], rem: [] }, watchers: { add: [], rem: [7] } }),
    },
  ],
  set_task_start_date: [
    {
      input: { ...onTask, start_date: "2026-12-24" },
      sent: put({ start_date: DAY_24_NOON, start_date_time: false }),
    },
  ],
  set_task_due_date: [
    { input: { ...onTask, due_date: null }, sent: put({ due_date: null }) },
    { input: { ...onTask, due_date: 1797940800000 }, sent: put({ due_date: 1797940800000 }) },
  ],
  set_task_time_estimate: [
    {
      input: { ...onTask, hours: 0.25, points: 3 },
      sent: put({ time_estimate: 900_000, points: 3 }),
    },
  ],
  set_task_type: [
    { input: { ...onTask, custom_item_id: 1001 }, sent: put({ custom_item_id: 1001 }) },
  ],
  set_custom_field: [
    {
      input: { ...onTask, field_id: FIELD_STAGE, value: "opt-draft" },
      sent: [TASK_READ, [`POST /v2/task/${TASK}/field/${FIELD_STAGE}`, { value: "opt-draft" }]],
    },
  ],
  clear_custom_field: [
    {
      input: { ...onTask, field_id: FIELD_STAGE },
      sent: [TASK_READ, `DELETE /v2/task/${TASK}/field/${FIELD_STAGE}`],
    },
  ],

  create_space_tag: [
    {
      input: { space_id: SPACE, name: "Print", tag_bg: "#7B68EE" },
      sent: [
        "GET /v2/space/60/tag",
        ["POST /v2/space/60/tag", { tag: { name: "Print", tag_bg: "#7B68EE" } }],
      ],
    },
    { input: { space_id: SPACE, name: "launch" }, sent: ["GET /v2/space/60/tag"] },
  ],
  add_tag: [
    {
      input: { ...onTask, tag: "urgent" },
      sent: [TASK_READ, "GET /v2/space/60/tag", `POST /v2/task/${TASK}/tag/Urgent`],
    },
    { input: { ...onTask, tag: "launch" }, sent: [TASK_READ] },
  ],
  remove_tag: [
    {
      input: { ...onTask, tag: "LAUNCH" },
      sent: [TASK_READ, `DELETE /v2/task/${TASK}/tag/Launch`],
    },
    { input: { ...onTask, tag: "Urgent" }, sent: [TASK_READ] },
  ],
  add_dependency: [
    {
      input: { ...onTask, depends_on: TASK_TWO },
      sent: [TASK_READ, [`POST /v2/task/${TASK}/dependency`, { depends_on: TASK_TWO }]],
    },
    {
      input: { ...onTask, dependency_of: TASK_TWO },
      sent: [TASK_READ, [`POST /v2/task/${TASK}/dependency`, { dependency_of: TASK_TWO }]],
    },
  ],
  remove_dependency: [
    {
      input: { ...onTask, depends_on: "86c1first" },
      sent: [TASK_READ, `DELETE /v2/task/${TASK}/dependency?depends_on=86c1first`],
    },
  ],
  link_tasks: [
    {
      input: { ...onTask, links_to: TASK_TWO },
      sent: [TASK_READ, `POST /v2/task/${TASK}/link/${TASK_TWO}`],
    },
  ],
  unlink_tasks: [
    {
      input: { ...onTask, links_to: "86c1linked" },
      sent: [TASK_READ, `DELETE /v2/task/${TASK}/link/86c1linked`],
    },
  ],
  create_checklist: [
    {
      input: { ...onTask, name: "After launch" },
      sent: [TASK_READ, [`POST /v2/task/${TASK}/checklist`, { name: "After launch" }]],
    },
  ],
  rename_checklist: [
    {
      input: { ...onTask, checklist_id: CHECKLIST, name: "Before", position: 0 },
      sent: [TASK_READ, [`PUT /v2/checklist/${CHECKLIST}`, { name: "Before", position: 0 }]],
    },
  ],
  add_checklist_item: [
    {
      input: { ...onTask, checklist_id: CHECKLIST, name: "Order", assignee: 8 },
      sent: [
        TASK_READ,
        [`POST /v2/checklist/${CHECKLIST}/checklist_item`, { name: "Order", assignee: 8 }],
      ],
    },
  ],
  edit_checklist_item: [
    {
      input: {
        ...onTask,
        checklist_id: CHECKLIST,
        checklist_item_id: ITEM,
        name: "Read it twice",
        assignee: null,
      },
      sent: [TASK_READ, [`PUT ${ITEM_AT}`, { name: "Read it twice", assignee: null }]],
    },
  ],
  tick_checklist_item: [
    {
      input: { ...onTask, checklist_id: CHECKLIST, checklist_item_id: ITEM },
      sent: [TASK_READ, [`PUT ${ITEM_AT}`, { resolved: true }]],
    },
    {
      input: { ...onTask, checklist_id: CHECKLIST, checklist_item_id: ITEM, resolved: false },
      sent: [TASK_READ, [`PUT ${ITEM_AT}`, { resolved: false }]],
    },
  ],
  delete_checklist_item: [
    {
      input: { ...onTask, checklist_id: CHECKLIST, checklist_item_id: ITEM },
      sent: [TASK_READ, `DELETE ${ITEM_AT}`],
    },
  ],
  delete_checklist: [
    {
      input: { ...onTask, checklist_id: CHECKLIST },
      sent: [TASK_READ, `DELETE /v2/checklist/${CHECKLIST}`],
    },
  ],

  list_task_comments: [
    { input: { task_id: TASK }, sent: [`GET /v2/task/${TASK}/comment`] },
    {
      input: { task_id: TASK, start: "1797600000789", start_id: COMMENT },
      given: (clickup) => {
        clickup.answers[`GET /v2/task/${TASK}/comment`] = {
          comments: [comment(COMMENT, SAM, { reply_count: 1 })],
        };
      },
      sent: [
        `GET /v2/task/${TASK}/comment?start=1797600000789&start_id=${COMMENT}`,
        `GET /v2/comment/${COMMENT}/reply`,
      ],
    },
  ],
  list_list_comments: [{ input: { list_id: LIST }, sent: ["GET /v2/list/901/comment"] }],
  list_view_comments: [{ input: { view_id: VIEW }, sent: [`GET /v2/view/${VIEW}/comment`] }],
  list_comment_replies: [
    { input: { comment_id: COMMENT }, sent: [`GET /v2/comment/${COMMENT}/reply`] },
  ],
  comment_on_task: [
    {
      input: { ...onTask, comment_text: "Printed" },
      sent: [
        TASK_READ,
        [`POST /v2/task/${TASK}/comment`, { comment_text: "Printed", notify_all: false }],
      ],
    },
  ],
  reply_to_comment: [
    {
      input: { ...onTask, comment_id: COMMENT, comment_markdown: "**Yes**", notify_all: true },
      sent: [
        TASK_READ,
        `GET /v2/task/${TASK}/comment`,
        [`POST /v2/comment/${COMMENT}/reply`, { comment_markdown: "**Yes**", notify_all: true }],
      ],
    },
  ],
  comment_on_list: [
    {
      input: { list_id: LIST, comment_text: "Paused", assignee: 8 },
      sent: [
        ["POST /v2/list/901/comment", { comment_text: "Paused", assignee: 8, notify_all: false }],
      ],
    },
  ],
  comment_on_view: [
    {
      input: { view_id: VIEW, comment: [{ text: "Hi " }, { type: "tag", user: { id: 8 } }] },
      sent: [
        [
          `POST /v2/view/${VIEW}/comment`,
          { comment: [{ text: "Hi " }, { type: "tag", user: { id: 8 } }], notify_all: false },
        ],
      ],
    },
  ],
  assign_comment: [
    {
      input: { view_id: VIEW, comment_id: "90100021", assignee: 8 },
      sent: [`GET /v2/view/${VIEW}/comment`, ["PUT /v2/comment/90100021", { assignee: 8 }]],
    },
  ],
  edit_comment: [
    {
      input: { list_id: LIST, comment_id: "90100011", comment_text: "Looks fine" },
      sent: [
        "GET /v2/list/901/comment",
        ["PUT /v2/comment/90100011", { comment_text: "Looks fine" }],
      ],
    },
  ],
  resolve_comment: [
    {
      input: { ...onTask, comment_id: COMMENT },
      sent: [
        TASK_READ,
        `GET /v2/task/${TASK}/comment`,
        [`PUT /v2/comment/${COMMENT}`, { resolved: true }],
      ],
    },
  ],

  list_time_entries: [
    {
      input: { start_date: "2026-12-24", end_date: "2026-12-24", assignee: [7, 8], list_id: LIST },
      sent: [
        `GET ${TIME}?list_id=901&include_location_names=true&start_date=${DAY_24}&end_date=${DAY_24 + 24 * 3_600_000 - 1}&assignee=7,8`,
      ],
    },
    {
      input: { everyone: true },
      sent: ["GET /v2/team", `GET ${TIME}?include_location_names=true&assignee=7,8`],
    },
  ],
  get_time_entry: [{ input: { entry_id: "4001" }, sent: [`GET ${TIME}/4001`] }],
  get_running_timer: [{ input: { assignee: 8 }, sent: [`GET ${TIME}/current?assignee=8`] }],
  create_time_entry: [
    {
      input: { task_id: TASK, start: "2026-12-24T09:00:00Z", hours: 1.5, billable: true },
      sent: [
        [
          `POST ${TIME}`,
          {
            tid: TASK,
            start: Date.UTC(2026, 11, 24, 9),
            duration: 5_400_000,
            billable: true,
          },
        ],
      ],
    },
    {
      input: { start: 1797900000000, end: 1797900060000 },
      sent: [[`POST ${TIME}`, { start: 1797900000000, end: 1797900060000, duration: 60_000 }]],
    },
  ],
  update_time_entry: [
    {
      input: {
        entry_id: "4001",
        description: "Proofs",
        tags: [{ name: "print" }],
        tag_action: "add",
      },
      sent: [
        [
          `PUT ${TIME}/4001`,
          { description: "Proofs", tags: [{ name: "print" }], tag_action: "add" },
        ],
      ],
    },
  ],
  start_timer: [{ input: { task_id: TASK }, sent: [[`POST ${TIME}/start`, { tid: TASK }]] }],
  stop_timer: [{ input: {}, sent: [`POST ${TIME}/stop`] }],
  delete_time_entry: [{ input: { entry_id: "4001" }, sent: [`DELETE ${TIME}/4001`] }],

  list_views: [
    { input: { list_id: LIST }, sent: ["GET /v2/list/901/view"] },
    { input: { folder_id: FOLDER }, sent: ["GET /v2/folder/70/view"] },
    { input: { space_id: SPACE }, sent: ["GET /v2/space/60/view"] },
    { input: {}, sent: ["GET /v2/team/42/view"] },
  ],
  get_view: [{ input: { view_id: VIEW }, sent: [`GET /v2/view/${VIEW}`] }],
  list_view_tasks: [{ input: { view_id: VIEW }, sent: [`GET /v2/view/${VIEW}/task?page=0`] }],
  list_goals: [
    { input: { include_completed: true }, sent: ["GET /v2/team/42/goal?include_completed=true"] },
  ],
  get_goal: [{ input: { goal_id: "g-1" }, sent: ["GET /v2/goal/g-1"] }],

  list_docs: [
    {
      input: { parent_id: LIST, parent_type: "LIST", limit: 5 },
      sent: [`GET ${V3}/docs?parent_id=901&parent_type=LIST&limit=5`],
    },
  ],
  get_doc: [{ input: { doc_id: DOC }, sent: [`GET ${V3}/docs/${DOC}`] }],
  list_doc_pages: [
    {
      input: { doc_id: DOC, max_page_depth: -1 },
      sent: [`GET ${V3}/docs/${DOC}/page_listing?max_page_depth=-1`],
    },
  ],
  read_doc_page: [{ input: { doc_id: DOC, page_id: PAGE }, sent: [`GET ${PAGE_AT}`] }],
  read_doc_pages: [
    {
      input: { doc_id: DOC, content_format: "text/plain" },
      sent: [`GET ${V3}/docs/${DOC}/pages?content_format=text/plain`],
    },
  ],
  create_doc: [
    {
      input: { name: "Guide", parent: { id: LIST, type: "LIST" } },
      sent: [
        [
          `POST ${V3}/docs`,
          { name: "Guide", parent: { id: "901", type: "LIST" }, create_page: true },
        ],
      ],
    },
    {
      input: { name: "Guide", content: "# Start" },
      given: (clickup) => {
        clickup.answers[`POST ${V3}/docs`] = { id: DOC, name: "Guide" };
      },
      sent: [
        [`POST ${V3}/docs`, { name: "Guide", create_page: false }],
        [
          `POST ${V3}/docs/${DOC}/pages`,
          { name: "Guide", content: "# Start", content_format: "text/md" },
        ],
      ],
    },
  ],
  create_doc_page: [
    {
      input: { doc_id: DOC, name: "Costs", parent_page_id: PAGE },
      sent: [[`POST ${V3}/docs/${DOC}/pages`, { name: "Costs", parent_page_id: PAGE }]],
    },
  ],
  update_doc_page: [
    {
      input: { doc_id: DOC, page_id: PAGE, content: "# New", archived: false },
      sent: [[`PUT ${PAGE_AT}`, { content: "# New", archived: false }]],
    },
  ],
  append_doc_page: [
    {
      input: { doc_id: DOC, page_id: PAGE, content: "More" },
      sent: [[`PUT ${PAGE_AT}`, { content: "More", content_edit_mode: "append" }]],
    },
  ],
  rename_doc_page: [
    {
      input: { doc_id: DOC, page_id: PAGE, name: "Welcome" },
      sent: [[`PUT ${PAGE_AT}`, { name: "Welcome" }]],
    },
  ],

  list_channels: [
    {
      input: { channel_types: ["DM", "GROUP_DM"], with_message_since: "2026-12-24" },
      // API v3 repeats a list's plain name.
      sent: [
        `GET ${V3}/chat/channels?channel_types=DM&channel_types=GROUP_DM&with_message_since=${DAY_24}`,
      ],
    },
  ],
  get_channel: [{ input: { channel_id: CHANNEL }, sent: [`GET ${V3}/chat/channels/${CHANNEL}`] }],
  list_channel_members: [
    { input: { channel_id: CHANNEL }, sent: [`GET ${V3}/chat/channels/${CHANNEL}/members`] },
  ],
  list_channel_messages: [
    {
      input: { channel_id: CHANNEL, limit: 20 },
      sent: [`GET ${V3}/chat/channels/${CHANNEL}/messages?limit=20`],
    },
  ],
  list_message_replies: [
    { input: { message_id: MESSAGE }, sent: [`GET ${V3}/chat/messages/${MESSAGE}/replies`] },
  ],
  send_channel_message: [
    {
      input: { channel_id: CHANNEL, content: "Live now", assignee: 8 },
      sent: [
        [
          `POST ${V3}/chat/channels/${CHANNEL}/messages`,
          { type: "message", content: "Live now", assignee: "8" },
        ],
      ],
    },
  ],
  reply_to_channel_message: [
    {
      input: { message_id: MESSAGE, content: "On my way", send_reply_to_channel: true },
      sent: [
        [
          `POST ${V3}/chat/messages/${MESSAGE}/replies`,
          { type: "message", content: "On my way", send_reply_to_channel: true },
        ],
      ],
    },
  ],
  open_direct_message: [
    {
      input: { user_ids: [8] },
      sent: [[`POST ${V3}/chat/channels/direct_message`, { user_ids: ["8"] }]],
    },
  ],
  react_to_message: [
    {
      input: { message_id: MESSAGE, reaction: "thumbsup" },
      sent: [[`POST ${V3}/chat/messages/${MESSAGE}/reactions`, { reaction: "thumbsup" }]],
    },
  ],
  edit_chat_message: [
    {
      input: { message_id: MESSAGE, content: "Lunch at 1?" },
      sent: [
        `GET ${V3}/chat/messages/${MESSAGE}?content_format=text/md`,
        [`PATCH ${V3}/chat/messages/${MESSAGE}`, { content: "Lunch at 1?" }],
      ],
    },
  ],
};

let clickup: ConnectedClickUp;
beforeAll(async () => {
  clickup = await connectedClickUp({
    localFile: async () => ({
      name: PLANNED_FILE.name,
      path: `/work/${PLANNED_FILE.name}`,
      bytes: Buffer.from(PLANNED_FILE.text),
      sha256: PLANNED_SHA,
    }),
  });
});
afterAll(() => clickup.close());
beforeEach(() => clickup.forget());

const sentNow = (): Sent[] =>
  clickup.seen.map((one) => (one.body === undefined ? one.line : [one.line, one.body]));
const lineOf = (sent: Sent) => (typeof sent === "string" ? sent : sent[0]);

describe("the plan's 113 ClickUp actions", () => {
  it("are all there, each in its group and in the plan's order, and no other", () => {
    const groups = new Map<string, string[]>();
    for (const action of clickup.starting.actions)
      groups.set(action.group?.id ?? "", [
        ...(groups.get(action.group?.id ?? "") ?? []),
        action.name,
      ]);
    expect([...groups.keys()]).toEqual(Object.keys(PLAN));
    for (const [group, { reads, asks, off }] of Object.entries(PLAN))
      expect([...(groups.get(group) ?? [])].sort()).toEqual(
        [...names(reads), ...names(asks), ...names(off)].sort(),
      );
    expect(clickup.starting.actions).toHaveLength(113);
  });

  it("start as the plan says: three deletions off, everything else asking", () => {
    const rules = Object.fromEntries(
      clickup.starting.actions.map((action) => [action.name, action.rule]),
    );
    const off = Object.values(PLAN).flatMap((group) => names(group.off));
    expect(
      Object.entries(rules)
        .filter(([, rule]) => rule === "never")
        .map(([name]) => name)
        .sort(),
    ).toEqual([...off].sort());
    expect(new Set(Object.values(rules))).toEqual(new Set(["ask", "never"]));
  });

  it("say what each does: reads, changes, and the seven that speak for the person", () => {
    const by = (effect: string) =>
      clickup.starting.actions
        .filter((action) => action.effect === effect)
        .map((action) => action.name)
        .sort();
    expect(by("reads")).toEqual(
      Object.values(PLAN)
        .flatMap((group) => names(group.reads))
        .sort(),
    );
    expect(by("sends")).toEqual(names(SENDS).sort());
  });
});

describe("what each ClickUp action sends", () => {
  const cases = Object.entries(CASES).flatMap(([action, list]) =>
    list.map((one, at) => ({ action, title: `${action}${at ? ` (${at + 1})` : ""}`, ...one })),
  );

  it.each(cases)("$title", async ({ action, input, sent, given }) => {
    given?.(clickup);
    const answer = await clickup.ask(action, input);
    expect(answer.refused, answer.text).toBeUndefined();
    // Reads may go side by side, in any order; a write goes after what it was checked against.
    const reads = sent.every((one) => lineOf(one).startsWith("GET "));
    const ordered = (list: Sent[]) => (reads ? [...list].sort() : list);
    expect(ordered(sentNow())).toEqual(ordered(sent));
  });

  it("is written down for every action, and together they use every route the broker sends to", () => {
    expect(Object.keys(CASES).sort()).toEqual(
      clickup.starting.actions.map((action) => action.name).sort(),
    );
    const used = new Set(
      cases.flatMap(({ sent }) =>
        sent.map(lineOf).flatMap((line) => {
          const [, method = "", path = ""] = /^(\S+) ([^?]*)/.exec(line) ?? [];
          const found = matchClickUpRoute(method, path);
          return found ? [`${method} ${found.route.template}`] : [];
        }),
      ),
    );
    expect([...used].sort()).toEqual(
      CLICKUP_ROUTES.map((route) => `${route.method} ${route.template}`).sort(),
    );
  });
});

describe("what a ClickUp action refuses, with no change sent", () => {
  const elsewhere = { task_id: TASK, list_id: "555" };
  const refusals: {
    why: string;
    action: string;
    input: unknown;
    says: string;
    given?: (clickup: ConnectedClickUp) => void;
  }[] = [
    ...names(
      "archive_task unarchive_task clear_custom_field set_task_status comment_on_task delete_checklist move_task attach_file_to_task",
    ).map((action) => ({
      why: `${action} on a task in another List than the one approved`,
      action,
      input: {
        ...elsewhere,
        ...({
          clear_custom_field: { field_id: FIELD_STAGE },
          set_task_status: { status: "done" },
          comment_on_task: { comment_text: "Hi" },
          delete_checklist: { checklist_id: CHECKLIST },
          move_task: { to_list_id: LIST_TWO },
          attach_file_to_task: { path: "/work/plan.pdf", sha256: PLANNED_SHA },
        }[action] ?? {}),
      },
      says: "not in List 555",
    })),
    {
      why: "a task of another workspace the token also reaches",
      action: "rename_task",
      input: { ...onTask, name: "X" },
      says: "is in workspace 43",
      given: (clickup) => {
        clickup.answers[TASK_READ] = task(TASK, { team_id: "43" });
      },
    },
    {
      why: "a goal of another workspace",
      action: "get_goal",
      input: { goal_id: "g-1" },
      says: "is in workspace 43",
      given: (clickup) => {
        clickup.answers["GET /v2/goal/g-1"] = { goal: { id: "g-1", team_id: "43" } };
      },
    },
    {
      why: "a tag the Space does not have, naming the ones it has",
      action: "add_tag",
      input: { ...onTask, tag: "Lunch" },
      says: 'Its tags: "Launch", "Urgent"',
    },
    {
      why: "a checklist that is on another task",
      action: "rename_checklist",
      input: { ...onTask, checklist_id: "other", name: "X" },
      says: "has no checklist other",
    },
    {
      why: "a checklist line that is not in that checklist",
      action: "delete_checklist_item",
      input: { ...onTask, checklist_id: CHECKLIST, checklist_item_id: "other" },
      says: "has no item other",
    },
    {
      why: "a comment that is not on that task",
      action: "reply_to_comment",
      input: { ...onTask, comment_id: "90100011", comment_text: "Hi" },
      says: "not among the 250 newest comments",
    },
    {
      why: "an edit of someone else's comment",
      action: "edit_comment",
      input: { ...onTask, comment_id: "90100002", comment_text: "No" },
      says: "written by someone else",
    },
    {
      why: "an edit of someone else's chat message",
      action: "edit_chat_message",
      input: { message_id: MESSAGE_BY_KIM, content: "No" },
      says: "written by someone else",
    },
    {
      why: "adding to a task's description ClickUp did not show",
      action: "append_task_description",
      input: { ...onTask, markdown_content: "More" },
      says: "did not show task",
      given: (clickup) => {
        clickup.answers[TASK_READ] = task(TASK, { description: undefined });
      },
    },
    {
      why: "adding to a List's description ClickUp did not show",
      action: "append_list_description",
      input: { list_id: LIST, markdown_content: "More" },
      says: "did not show List",
      given: (clickup) => {
        clickup.answers["GET /v2/list/901"] = { id: LIST, name: "Launch" };
      },
    },
    {
      why: "adding to a task's description ClickUp showed without its formatting",
      action: "append_task_description",
      input: { ...onTask, markdown_content: "More" },
      says: "only as plain text",
      given: (clickup) => {
        clickup.answers[TASK_READ] = task(TASK, { description: "First draft" });
      },
    },
    {
      why: "adding to a List's description ClickUp showed without its formatting",
      action: "append_list_description",
      input: { list_id: LIST, markdown_content: "More" },
      says: "only as plain text",
      given: (clickup) => {
        clickup.answers["GET /v2/list/901"] = {
          id: LIST,
          content: "For the launch",
          markdown_content: "",
        };
      },
    },
    {
      why: "subtasks ClickUp answers mixed with other tasks",
      action: "list_subtasks",
      input: { task_id: TASK },
      says: "they are not known",
      given: (clickup) => {
        clickup.answers[TASK_READ] = task(TASK);
        clickup.answers["GET /v2/team/42/task"] = { tasks: [task("86c1other")] };
      },
    },
  ];

  it.each(refusals)("$why", async ({ action, input, says, given }) => {
    given?.(clickup);
    const answer = await clickup.ask(action, input);
    expect(answer.refused).toBeTruthy();
    expect(answer.text).toContain(says);
    expect(clickup.seen.filter((one) => one.method !== "GET")).toEqual([]);
  });

  it.each([
    [
      "two estimates for one task",
      "set_task_time_estimate",
      { ...onTask, hours: 1, time_estimate: 1 },
      "not both",
    ],
    [
      "a day no month has",
      "set_task_due_date",
      { ...onTask, due_date: "2026-02-30" },
      "Write a date as",
    ],
    [
      "a moment without its zone",
      "set_task_due_date",
      { ...onTask, due_date: "2026-12-24T09:30:00" },
      "Write a date as",
    ],
    [
      "an empty value for a field",
      "set_custom_field",
      { ...onTask, field_id: FIELD_STAGE, value: [] },
      "clear_custom_field",
    ],
    [
      "taking a task out of its home List",
      "remove_task_from_list",
      { ...onTask, from_list_id: LIST },
      "home List",
    ],
    ["a task under itself", "set_task_parent", { ...onTask, parent: TASK }, "own parent"],
    [
      "a dependency both ways",
      "add_dependency",
      { ...onTask, depends_on: "a1", dependency_of: "a2" },
      "exactly one",
    ],
    [
      "a comment without its place",
      "resolve_comment",
      { comment_id: COMMENT },
      "Say where the comment is",
    ],
    [
      "a comment said twice",
      "comment_on_list",
      { list_id: LIST, comment_text: "a", comment_markdown: "b" },
      "exactly one",
    ],
    ["an id that is a path", "get_task", { task_id: "../team" }, "An id is"],
    [
      "time that ends without a start",
      "update_time_entry",
      { entry_id: "4001", end: 1797900060000 },
      "start and end together",
    ],
    [
      "time that ends before it starts",
      "create_time_entry",
      { start: "2026-12-24T09:00:00Z", end: "2026-12-24T08:00:00Z" },
      "end must be after the start",
    ],
    [
      "time that ends as it starts",
      "create_time_entry",
      { start: "2026-12-24", end: "2026-12-24" },
      "end must be after the start",
    ],
    [
      "a time entry moved to end before it starts",
      "update_time_entry",
      { entry_id: "4001", start: 1797900060000, end: 1797900000000 },
      "end must be after the start",
    ],
    [
      "time that ends on a day no month has",
      "create_time_entry",
      { start: "2026-02-27", end: "2026-02-30" },
      "Write a date as",
    ],
    [
      "a List in a folder and a Space at once",
      "create_list",
      { folder_id: FOLDER, space_id: SPACE, name: "X" },
      "exactly one",
    ],
  ])("%s, before ClickUp is asked anything", async (_why, action, input, says) => {
    const answer = await clickup.ask(action, input);
    expect(answer.refused).toBe("invalid");
    expect(answer.text).toContain(says);
    expect(clickup.seen).toEqual([]);
  });
});

describe("a lasting yes", () => {
  /** The place an action's yes covers, as the approval card and the crew read it. */
  const scopes = async (action: string, input: unknown) => {
    const { CLICKUP_ACTIONS } = await import("./actions");
    const spec = CLICKUP_ACTIONS.find((one) => one.name === action);
    return spec?.scope?.(spec.input.parse(input)) ?? { key: "", words: "" };
  };

  it("is keyed to one place: a List, a folder, a Space, a view, a Doc, a channel, a message or a workspace's time entries", async () => {
    const pairs: [string, unknown, unknown, string][] = [
      ["create_task", { list_id: "l1", name: "A" }, { list_id: "l2", name: "A" }, "l1"],
      ["rename_folder", { folder_id: "f1", name: "A" }, { folder_id: "f2", name: "A" }, "f1"],
      ["create_folder", { space_id: "s1", name: "A" }, { space_id: "s2", name: "A" }, "s1"],
      [
        "comment_on_view",
        { view_id: "v1", comment_text: "A" },
        { view_id: "v2", comment_text: "A" },
        "v1",
      ],
      ["create_doc_page", { doc_id: "d1", name: "A" }, { doc_id: "d2", name: "A" }, "d1"],
      [
        "send_channel_message",
        { channel_id: "c1", content: "A" },
        { channel_id: "c2", content: "A" },
        "c1",
      ],
      [
        "reply_to_channel_message",
        { message_id: "m1", content: "A" },
        { message_id: "m2", content: "A" },
        "m1",
      ],
      ["open_direct_message", { user_ids: [7] }, { user_ids: [8] }, "7"],
    ];
    const keys = new Set<string>();
    for (const [action, one, other, words] of pairs) {
      const here = await scopes(action, one);
      expect(here.words).toContain(words);
      expect(here.words).not.toContain("undefined");
      keys.add(here.key).add((await scopes(action, other)).key);
    }
    keys.add((await scopes("stop_timer", {})).key);
    expect(keys.size).toBe(pairs.length * 2 + 1);
  });

  it("covers a move by both its Lists, not only the one a task leaves", async () => {
    const move = (to: string) => scopes("move_task", { ...onTask, to_list_id: to });
    expect((await move("902")).key).not.toBe((await move("903")).key);
    expect((await move("902")).words).toContain("902");
    expect((await move("902")).words).toContain("901");
  });

  it("covers a task by the List it is in", async () => {
    expect(await scopes("archive_task", onTask)).toEqual(
      await scopes("create_task", { list_id: LIST, name: "A" }),
    );
  });
});
