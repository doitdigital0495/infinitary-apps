import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import {
  actionsOf,
  besides,
  CLICKUP_FILE_MAX,
  type ClickUpAction,
  type ClickUpCall,
  ClickUpFileAnswer,
  ClickUpRefusal,
  plainRead,
} from "../action";
import {
  asText,
  attachmentFacts,
  commentFacts,
  commentFiles,
  fieldOptions,
  type Json,
  record,
  records,
  taskFacts,
} from "../facts";
import {
  cursor,
  customTaskIds,
  detail,
  flag,
  id,
  limit,
  moment,
  msOf,
  page,
  taskId,
  text,
  userId,
} from "../fields";
import { score, termsOf } from "../match";
import { commentAt, commentPage, fewAtATime, inWorkspace, unlessRefused } from "../reach";

const action = actionsOf("read_tasks");
const reads = { effect: "reads" } as const;

const names = (what: string) => z.array(z.string().min(1).max(200)).min(1).max(100).describe(what);
const people = z
  .array(z.union([userId, z.string().regex(/^\d{1,20}$/)]))
  .min(1)
  .max(100);

/** What narrows a page of tasks, alike for one List and for the whole workspace. */
// i18n-exempt: served to the model
const filters = {
  page: page.optional(),
  order_by: z.enum(["id", "created", "updated", "due_date"]).optional(),
  reverse: flag("Answer them the other way round.").optional(),
  subtasks: flag("Also answer subtasks; left out, only top-level tasks come.").optional(),
  statuses: names("Only tasks with one of these statuses, by name.").optional(),
  include_closed: flag("Also answer closed tasks; left out, they are missing.").optional(),
  assignees: people.describe("Only tasks for one of these people, by user id.").optional(),
  tags: names("Only tasks with one of these tags.").optional(),
  due_date_gt: moment("Due after").optional(),
  due_date_lt: moment("Due before").optional(),
  date_created_gt: moment("Created after").optional(),
  date_created_lt: moment("Created before").optional(),
  date_updated_gt: moment("Updated after").optional(),
  date_updated_lt: moment("Updated before").optional(),
  date_done_gt: moment("Done after").optional(),
  date_done_lt: moment("Done before").optional(),
  custom_fields: z
    .array(
      z.strictObject({
        field_id: z.string().min(1).max(100),
        operator: z.string().min(1).max(20),
        value: z.json().optional(),
      }),
    )
    .min(1)
    .max(20)
    .describe(
      'Only tasks whose fields fit all of these, such as {"field_id": "...", "operator": "=", "value": "..."}.',
    )
    .optional(),
  custom_items: z
    .array(z.number().int().min(0))
    .min(1)
    .max(50)
    .describe("Only these task types, by id; 0 is a plain task.")
    .optional(),
  include_markdown_description: flag("Also answer each description, in Markdown.").optional(),
} as const;

/** ClickUp's query for the filters: lists of values, moments in milliseconds, fields as JSON. */
function taskQuery(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).map(([name, value]) => {
      if (/_(gt|lt)$/.test(name))
        return [name, msOf(value as string | number, name.endsWith("_lt") ? "start" : "end")];
      return [name, name === "custom_fields" ? JSON.stringify(value) : value];
    }),
  );
}

/** A page of tasks as facts, with the choices their fields offer, or ClickUp's own answer. */
function tasksAnswer(answer: unknown, asked: "facts" | "full" | undefined): unknown {
  if (asked === "full") return answer;
  const { tasks: found, ...rest } = record(answer);
  const tasks = records(found);
  return {
    tasks: tasks.map((task) => taskFacts(task)),
    ...("last_page" in rest ? { last_page: rest.last_page } : {}),
    field_options: fieldOptions(tasks),
  };
}

const TASKS_A_PAGE = 100;

/**
 * A task's direct subtasks. ClickUp leaves them out of some tasks' own
 * answer, so the workspace is asked for them by parent, and that answer is
 * used only when every task in it names this parent.
 */
async function subtasksOf(call: ClickUpCall, task: Json): Promise<Json[]> {
  if (Array.isArray(task.subtasks)) return records(task.subtasks);
  const found: Json[] = [];
  for (let at = 0; ; at++) {
    const tasks = records(
      record(
        await call.read(`/v2/team/${call.workspace}/task`, {
          parent: task.id,
          subtasks: true,
          include_closed: true,
          page: at,
        }),
      ).tasks,
    );
    if (tasks.some((one) => one.parent !== task.id))
      throw new ClickUpRefusal(
        // i18n-exempt: refusal served to the model
        `ClickUp did not answer task ${String(task.id)}'s subtasks alone, so they are not known.`,
      );
    found.push(...tasks);
    if (tasks.length < TASKS_A_PAGE) return found;
  }
}

const customQuery = (call: ClickUpCall, custom: boolean | undefined) =>
  custom ? { custom_task_ids: true, team_id: call.workspace } : {};

/** A search reads this many pages of the newest tasks, fewer when it is narrowed. */
const SEARCH_PAGES = 30;
const NARROWED_PAGES = 10;
const SEARCH_ANSWERS = 50;

// i18n-exempt: served to the model
export const taskReadActions: readonly ClickUpAction[] = [
  action({
    ...reads,
    name: "search_tasks",
    label: m.integrationsClickUpSearchTasks,
    description: `Find tasks by words in the name, description, tags, people, List, folder or Space, or by id; small spelling slips still match, and a task with more of the words comes first. Reads the ${SEARCH_PAGES * TASKS_A_PAGE} tasks updated last (${NARROWED_PAGES * TASKS_A_PAGE} when narrowed), closed ones only with include_closed. searched_all says whether that was every task. With no query it answers the ones updated last.`,
    fields: {
      query: text("Words to look for, or a task id.", 500).optional(),
      list_ids: names("Only in these Lists.").optional(),
      folder_ids: names("Only in these folders.").optional(),
      space_ids: names("Only in these Spaces.").optional(),
      assignees: filters.assignees,
      statuses: filters.statuses,
      tags: filters.tags,
      include_closed: filters.include_closed,
      limit: z.number().int().min(1).max(SEARCH_ANSWERS).describe("How many to answer.").optional(),
    },
    run: async (input, call) => {
      const narrowed = [
        input.list_ids,
        input.folder_ids,
        input.space_ids,
        input.assignees,
        input.statuses,
        input.tags,
      ].some((value) => value !== undefined);
      const query = {
        order_by: "updated",
        subtasks: true,
        ...(input.include_closed ? { include_closed: true } : {}),
        list_ids: input.list_ids,
        project_ids: input.folder_ids,
        space_ids: input.space_ids,
        assignees: input.assignees,
        statuses: input.statuses,
        tags: input.tags,
      };
      const most = narrowed ? NARROWED_PAGES : SEARCH_PAGES;
      const terms = termsOf(input.query ?? "");
      const answers = input.limit ?? SEARCH_ANSWERS;
      const found = new Map<string, Json>();
      let searchedAll = false;
      for (let at = 0; at < most && !searchedAll; at += 5) {
        const pages = await fewAtATime(
          Array.from({ length: Math.min(5, most - at) }, (_, step) => at + step),
          async (one) =>
            records(
              record(await call.read(`/v2/team/${call.workspace}/task`, { ...query, page: one }))
                .tasks,
            ),
        );
        for (const tasks of pages) for (const task of tasks) found.set(String(task.id), task);
        searchedAll = pages.some((tasks) => tasks.length < TASKS_A_PAGE);
        if (terms.length === 0 && found.size >= answers) break;
      }
      // A task named by its id may be older than every page read above.
      const named = await fewAtATime(
        terms.filter(
          (term) => /^[a-z0-9]{6,16}$/.test(term) && /\d/.test(term) && !found.has(term),
        ),
        (term) => unlessRefused(call.read(`/v2/task/${term}`)),
      );
      for (const task of named.map(record))
        if (task.id !== undefined && String(task.team_id ?? call.workspace) === call.workspace)
          found.set(String(task.id), task);
      const ranked =
        terms.length === 0
          ? [...found.values()]
          : [...found.values()]
              .map((task) => ({ task, fit: score(terms, searchable(task)) }))
              .filter((one) => one.fit > 0)
              .sort((a, b) => b.fit - a.fit)
              .map((one) => one.task);
      return {
        tasks: ranked.slice(0, answers).map((task) => {
          const { description: _description, ...facts } = taskFacts(task);
          return facts;
        }),
        found: ranked.length,
        searched: found.size,
        searched_all: searchedAll,
      };
    },
  }),
  action({
    ...reads,
    name: "list_tasks",
    label: m.integrationsClickUpListTasks,
    description:
      "A List's tasks, 100 a page. A task whose home is another List comes only with include_timl. A field a task leaves empty is not in its fields.",
    fields: {
      list_id: id("The List's id."),
      detail: detail.optional(),
      ...filters,
      archived: flag("Answer the archived tasks in place of the others.").optional(),
      include_timl: flag("Also answer tasks added here from another List.").optional(),
      watchers: people.describe("Only tasks one of these people watches.").optional(),
      custom_field: z.array(z.json()).min(1).max(20).optional(),
    },
    run: async (input, call) =>
      tasksAnswer(
        await call.read(`/v2/list/${input.list_id}/task`, {
          ...taskQuery(besides(input, ["list_id", "detail", "custom_field"])),
          ...(input.custom_field ? { custom_field: JSON.stringify(input.custom_field) } : {}),
        }),
        input.detail,
      ),
  }),
  action({
    ...reads,
    name: "filter_tasks",
    label: m.integrationsClickUpFilterTasks,
    description:
      "Tasks across the workspace that fit every filter given, 100 a page: by List, folder, Space, status, person, tag, date, custom field or parent.",
    fields: {
      detail: detail.optional(),
      ...filters,
      list_ids: names("Only in these Lists.").optional(),
      folder_ids: names("Only in these folders.").optional(),
      space_ids: names("Only in these Spaces.").optional(),
      parent: id("Only this task's subtasks; give subtasks: true as well.").optional(),
    },
    run: async (input, call) => {
      const { folder_ids, ...rest } = besides(input, ["detail"]);
      return tasksAnswer(
        await call.read(`/v2/team/${call.workspace}/task`, {
          ...taskQuery(rest),
          // ClickUp's API still calls a folder a project here.
          ...(folder_ids ? { project_ids: folder_ids } : {}),
        }),
        input.detail,
      );
    },
  }),
  action({
    ...reads,
    name: "get_task",
    label: m.integrationsClickUpGetTask,
    description:
      "One task: status, List and folder_path, description in Markdown, dates in milliseconds, people, tags, subtasks, checklists with their ids, files, every custom field with its option ids, and the tasks it is waiting_on, blocking and linked to. comments adds its newest ones.",
    fields: {
      task_id: taskId,
      detail: detail.optional(),
      include_subtasks: flag("true unless you say false.").optional(),
      include_markdown_description: flag("true unless you say false.").optional(),
      custom_fields: flag("ClickUp's own switch for the task's custom fields.").optional(),
      comments: z
        .number()
        .int()
        .min(0)
        .max(25)
        .describe("How many of its newest comments.")
        .optional(),
      custom_task_ids: customTaskIds.optional(),
    },
    run: async (input, call) => {
      const wantsSubtasks = input.include_subtasks !== false;
      const answer = await call.read(`/v2/task/${input.task_id}`, {
        include_subtasks: wantsSubtasks,
        include_markdown_description: input.include_markdown_description !== false,
        custom_fields: input.custom_fields,
        ...customQuery(call, input.custom_task_ids),
      });
      const task = record(answer);
      if (input.detail === "full" && !input.comments) return answer;
      const comments = input.comments
        ? (await commentPage(call, { task_id: String(task.id) })).comments
            .slice(0, input.comments)
            .map(commentFacts)
        : undefined;
      if (input.detail === "full") return { ...task, comments };
      const subtasks = wantsSubtasks ? await unlessRefused(subtasksOf(call, task)) : undefined;
      const facts = taskFacts({ ...task, subtasks }, true);
      return {
        ...facts,
        ...(wantsSubtasks && !subtasks ? { subtasks: null, subtasks_count: null } : {}),
        field_options: fieldOptions([task]),
        ...(comments ? { comments } : {}),
      };
    },
  }),
  action({
    ...reads,
    name: "list_subtasks",
    label: m.integrationsClickUpListSubtasks,
    description: "A task's direct subtasks, closed ones too.",
    fields: { task_id: taskId, custom_task_ids: customTaskIds.optional() },
    run: async (input, call) => {
      const task = record(
        await call.read(`/v2/task/${input.task_id}`, {
          include_subtasks: true,
          ...customQuery(call, input.custom_task_ids),
        }),
      );
      const subtasks = await subtasksOf(call, task);
      return { parent: task.id, subtasks: subtasks.map((one) => taskFacts(one)) };
    },
  }),
  action({
    ...reads,
    name: "list_task_lists",
    label: m.integrationsClickUpListTaskLists,
    description: "Every List a task is in, its home List and the ones it was added to.",
    fields: { task_id: taskId, cursor: cursor.optional(), limit: limit.optional() },
    run: plainRead("/v3/workspaces/{workspace}/tasks/{task_id}/lists"),
  }),
  action({
    ...reads,
    name: "list_task_tags",
    label: m.integrationsClickUpListTaskTags,
    description: "The tags a task carries.",
    fields: { task_id: taskId, cursor: cursor.optional(), limit: limit.optional() },
    run: plainRead("/v3/workspaces/{workspace}/tasks/{task_id}/tags"),
  }),
  action({
    ...reads,
    name: "list_task_attachments",
    label: m.integrationsClickUpListTaskAttachments,
    description:
      "The files on a task: id, name, size, type and address. save_task_attachment takes the id. A file inside a comment is listed with that comment.",
    fields: { task_id: taskId, custom_task_ids: customTaskIds.optional() },
    run: async (input, call) => {
      const task = record(
        await call.read(`/v2/task/${input.task_id}`, customQuery(call, input.custom_task_ids)),
      );
      return { task_id: task.id, attachments: records(task.attachments).map(attachmentFacts) };
    },
  }),
  action({
    ...reads,
    name: "save_task_attachment",
    label: m.integrationsClickUpSaveTaskAttachment,
    description: `Save one file of a task into your hand-over folder and answer its path. Up to ${CLICKUP_FILE_MAX / 1024 / 1024} MB. Give comment_id as well for a file inside a comment on the task.`,
    delivers: "file",
    fields: {
      task_id: taskId,
      attachment_id: z.string().min(1).max(200).describe("The file's id."),
      comment_id: id("The comment on the task that holds the file.").optional(),
    },
    run: async (input, call) => {
      const task = record(await call.read(`/v2/task/${input.task_id}`));
      // i18n-exempt: refusal served to the model
      inWorkspace(call, task.team_id, `Task ${input.task_id}`);
      const files =
        input.comment_id !== undefined
          ? commentFiles(await commentAt(call, { task_id: String(task.id) }, input.comment_id))
          : records(task.attachments).map(attachmentFacts);
      const file = files.find((one) => asText(one.id) === input.attachment_id);
      if (!file || typeof file.url !== "string")
        throw new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          `Task ${input.task_id} has no file ${input.attachment_id}${input.comment_id ? ` in comment ${input.comment_id}` : ""}. list_task_attachments answers the files' ids.`,
        );
      const tooBig = (size: number) =>
        new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          `The file is ${size} bytes, over the ${CLICKUP_FILE_MAX / 1024 / 1024} MB this action saves.`,
        );
      if (Number(file.size ?? 0) > CLICKUP_FILE_MAX) throw tooBig(Number(file.size));
      const { bytes, type } = await call.attachment(file.url);
      return new ClickUpFileAnswer({
        name: String(file.name ?? file.id),
        type: type ?? "application/octet-stream",
        bytes,
      });
    },
  }),
  action({
    ...reads,
    name: "get_time_in_status",
    label: m.integrationsClickUpGetTimeInStatus,
    description:
      "How long a task has been in its status and in each one before it. The workspace needs ClickUp's Total time in Status turned on.",
    fields: { task_id: taskId, custom_task_ids: customTaskIds.optional() },
    run: (input, call) =>
      call.read(
        `/v2/task/${input.task_id}/time_in_status`,
        customQuery(call, input.custom_task_ids),
      ),
  }),
];

function searchable(task: Json): { text: string; weight: number }[] {
  const joined = (value: unknown, key: string) =>
    records(value)
      .map((one) => String(one[key] ?? ""))
      .join(" ");
  const nameOf = (value: unknown) => String(record(value).name ?? "");
  return [
    { text: String(task.name ?? ""), weight: 3 },
    { text: String(task.id ?? ""), weight: 3 },
    { text: String(task.custom_id ?? ""), weight: 3 },
    { text: joined(task.tags, "name"), weight: 1.5 },
    { text: joined(task.assignees, "username"), weight: 1.5 },
    { text: nameOf(task.list), weight: 1 },
    { text: nameOf(task.folder), weight: 1 },
    { text: nameOf(task.space), weight: 1 },
    { text: String(task.text_content ?? task.description ?? ""), weight: 1 },
  ];
}
