import * as m from "@shared/i18n/messages.generated";
import { viewableType } from "@shared/viewableFiles";
import { z } from "zod";
import { contentTypeOf } from "../../../../forge/releaseFile";
import {
  actionsOf,
  besides,
  CLICKUP_FILE_MAX,
  type ClickUpAction,
  type ClickUpCall,
  ClickUpRefusal,
} from "../action";
import { asText, attachmentFacts, folderPath, type Json, record, taskFacts } from "../facts";
import {
  anyText,
  atMostOneOf,
  dateFields,
  detail,
  flag,
  hasTime,
  homeList,
  hours,
  hoursMs,
  id,
  inList,
  movePlace,
  newName,
  settableDate,
  settablePriority,
  taskId,
  userId,
} from "../fields";
import { taskInList, unlessRefused } from "../reach";

const action = actionsOf("create_tasks");
const changes = { effect: "changes" } as const;

/** A task as ClickUp answered a change of it. */
export const changedTask = (answer: unknown, asked: "facts" | "full" | undefined): unknown =>
  asked === "full" || record(answer).id === undefined ? answer : taskFacts(answer);

// i18n-exempt: served to the model
const newTask = {
  name: newName,
  markdown_content: anyText("The description in Markdown.").optional(),
  description: anyText("The description as plain text.").optional(),
  assignees: z.array(userId).max(100).describe("The people's user ids.").optional(),
  group_assignees: z.array(z.string().min(1).max(100)).max(50).optional(),
  tags: z.array(z.string().min(1).max(200)).max(100).describe("The tags' names.").optional(),
  status: z.string().min(1).max(200).describe("A status of the List, by name.").optional(),
  priority: settablePriority.optional(),
  due_date: settableDate("When it is due").optional(),
  due_date_time: hasTime.optional(),
  start_date: settableDate("When it starts").optional(),
  start_date_time: hasTime.optional(),
  time_estimate: z.number().int().min(0).describe("The estimate in milliseconds.").optional(),
  time_estimate_hours: hours.optional(),
  points: z.number().min(0).max(1_000_000).optional(),
  custom_item_id: z
    .number()
    .int()
    .min(0)
    .describe("The task type's id, from list_task_types; 0 is a plain task.")
    .optional(),
  custom_fields: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(100),
        value: z.json(),
        value_options: z.record(z.string(), z.json()).optional(),
      }),
    )
    .max(100)
    .describe(
      "The custom fields to fill, each with its id and value; a choice takes its option id.",
    )
    .optional(),
  links_to: id("Another task to link it to.").optional(),
  check_required_custom_fields: flag("true refuses a task without its required fields.").optional(),
  archived: flag("true creates it archived.").optional(),
  notify_all: flag("true also notifies the person who creates it.").optional(),
  detail: detail.optional(),
} as const;

const newTaskCheck = (input: Record<string, unknown>) =>
  atMostOneOf("time_estimate", "time_estimate_hours")(input) ??
  atMostOneOf("markdown_content", "description")(input);

const NOT_IN_BODY = [
  "list_id",
  "detail",
  "due_date",
  "due_date_time",
  "start_date",
  "start_date_time",
  "time_estimate_hours",
];
type NewTask = {
  due_date?: string | number | null | undefined;
  due_date_time?: boolean | undefined;
  start_date?: string | number | null | undefined;
  start_date_time?: boolean | undefined;
  time_estimate_hours?: number | undefined;
};
const newTaskBody = (input: NewTask): Json => ({
  ...besides(input as Json, NOT_IN_BODY),
  ...dateFields("due_date", input.due_date, input.due_date_time),
  ...dateFields("start_date", input.start_date, input.start_date_time),
  ...(input.time_estimate_hours !== undefined
    ? { time_estimate: hoursMs(input.time_estimate_hours) }
    : {}),
});

async function setArchived(
  input: { task_id: string; list_id: string; detail?: "facts" | "full" | undefined },
  call: ClickUpCall,
  archived: boolean,
) {
  const task = await taskInList(call, input);
  return changedTask(
    await call.write("PUT", `/v2/task/${String(task.id)}`, { body: { archived } }),
    input.detail,
  );
}

const PRIVATE_NAME =
  /^\.|^id_(rsa|dsa|ecdsa|ed25519)|\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|gpg|asc)$/i;
const PRIVATE_FOLDER = /[\\/]\.(ssh|gnupg|aws|azure|kube|docker)[\\/]|^\/(proc|sys|dev)\//i;
/**
 * Whether a file may hold a key or a sign-in, which ClickUp would show to
 * everyone who sees the task. Asked of the path as typed, before anyone is
 * asked, and again of the path it leads to, since a link can have any name.
 */
const mayHoldKey = (path: string): boolean =>
  PRIVATE_NAME.test(path.split(/[\\/]/).at(-1) ?? "") || PRIVATE_FOLDER.test(path);

// i18n-exempt: served to the model
export const taskWriteActions: readonly ClickUpAction[] = [
  action({
    ...changes,
    name: "create_task",
    label: m.integrationsClickUpCreateTask,
    description:
      "Create a task in a List. For a subtask use create_subtask; for a file, attach_file_to_task once it exists. Sent once: after an unknown outcome, look for the task before creating it again.",
    fields: { list_id: id("The List to create it in."), ...newTask },
    check: newTaskCheck,
    scope: inList,
    run: async (input, call) =>
      changedTask(
        await call.write("POST", `/v2/list/${input.list_id}/task`, { body: newTaskBody(input) }),
        input.detail,
      ),
  }),
  action({
    ...changes,
    name: "create_subtask",
    label: m.integrationsClickUpCreateSubtask,
    description: "Create a task under another one, in the same List as that one.",
    fields: {
      list_id: homeList,
      parent: id("The task it goes under, which must be in list_id."),
      ...newTask,
    },
    check: newTaskCheck,
    scope: inList,
    run: async (input, call) => {
      const parent = await taskInList(call, { task_id: input.parent, list_id: input.list_id });
      return changedTask(
        await call.write("POST", `/v2/list/${input.list_id}/task`, {
          body: { ...newTaskBody(input), parent: parent.id },
        }),
        input.detail,
      );
    },
  }),
  action({
    ...changes,
    name: "create_task_from_template",
    label: m.integrationsClickUpCreateTaskFromTemplate,
    description:
      "Create a task in a List from a task template; list_task_templates answers the ids.",
    fields: {
      list_id: id("The List to create it in."),
      template_id: id("The template's id."),
      name: newName,
    },
    scope: inList,
    run: (input, call) =>
      call.write("POST", `/v2/list/${input.list_id}/taskTemplate/${input.template_id}`, {
        body: { name: input.name },
      }),
  }),
  action({
    ...changes,
    name: "move_task",
    label: m.integrationsClickUpMoveTask,
    description:
      "Move a task to another home List and read it back there. A status the new List does not have needs status_mappings.",
    fields: {
      task_id: taskId,
      list_id: homeList,
      to_list_id: id("The List it goes to."),
      move_custom_fields: flag("true carries every custom field along.").optional(),
      custom_fields_to_move: z
        .array(z.string().min(1).max(100))
        .max(100)
        .describe("Only these custom fields, by id.")
        .optional(),
      status_mappings: z
        .array(
          z.strictObject({
            source_status: z.string().min(1).max(200),
            destination_status: z.string().min(1).max(200),
          }),
        )
        .max(100)
        .optional(),
    },
    scope: (input) => movePlace(input.list_id, input.to_list_id),
    run: async (input, call) => {
      const task = await taskInList(call, input);
      const id = String(task.id);
      await call.write(
        "PUT",
        `/v3/workspaces/${call.workspace}/tasks/${id}/home_list/${input.to_list_id}`,
        { body: besides(input, ["task_id", "list_id", "to_list_id"]) },
      );
      const now = record(await unlessRefused(call.read(`/v2/task/${id}`)));
      if (asText(record(now.list).id) !== input.to_list_id)
        return {
          task_id: id,
          sent: true,
          confirmed: false,
          // i18n-exempt: served to the model
          note: "ClickUp took the move, and the task does not read as moved yet. Read the task again; do not send the move again.",
        };
      return {
        task_id: id,
        sent: true,
        confirmed: true,
        destination: {
          list_id: input.to_list_id,
          list: record(now.list).name ?? null,
          folder_path: folderPath(now.folder),
        },
        status: record(now.status).status ?? null,
      };
    },
  }),
  action({
    ...changes,
    name: "add_task_to_list",
    label: m.integrationsClickUpAddTaskToList,
    description:
      "Show a task in a second List too; its home List stays. The workspace needs Tasks in Multiple Lists turned on.",
    fields: {
      task_id: taskId,
      list_id: homeList,
      to_list_id: id("The List it also appears in."),
    },
    scope: (input) => ({
      key: `add ${input.list_id} to ${input.to_list_id}`,
      words: `showing tasks of List ${input.list_id} in List ${input.to_list_id}`,
    }),
    run: async (input, call) => {
      const task = await taskInList(call, input);
      await call.write("POST", `/v2/list/${input.to_list_id}/task/${String(task.id)}`);
      return { task_id: task.id, list_id: input.list_id, also_in: input.to_list_id };
    },
  }),
  action({
    ...changes,
    name: "remove_task_from_list",
    label: m.integrationsClickUpRemoveTaskFromList,
    description:
      "Take a task out of a second List it was added to. The task and its home List stay; the home List itself is refused.",
    fields: {
      task_id: taskId,
      list_id: homeList,
      from_list_id: id("The second List it leaves."),
    },
    check: (input) =>
      input.from_list_id === input.list_id
        ? "from_list_id is the task's home List, which it cannot leave. move_task gives it another home; archive_task puts it away."
        : undefined,
    scope: (input) => ({
      key: `remove ${input.list_id} from ${input.from_list_id}`,
      words: `taking tasks of List ${input.list_id} out of List ${input.from_list_id}`,
    }),
    run: async (input, call) => {
      const task = await taskInList(call, input);
      await call.write("DELETE", `/v2/list/${input.from_list_id}/task/${String(task.id)}`);
      return { task_id: task.id, list_id: input.list_id, no_longer_in: input.from_list_id };
    },
  }),
  action({
    ...changes,
    name: "set_task_parent",
    label: m.integrationsClickUpSetTaskParent,
    description:
      "Put a task under another one, or a subtask under another parent. ClickUp cannot turn a subtask back into a task of its own this way.",
    fields: {
      task_id: taskId,
      list_id: homeList,
      parent: id("The task it goes under."),
      detail: detail.optional(),
    },
    check: (input) =>
      input.parent === input.task_id ? "A task cannot be its own parent." : undefined,
    scope: inList,
    run: async (input, call) => {
      const task = await taskInList(call, input);
      return changedTask(
        await call.write("PUT", `/v2/task/${String(task.id)}`, { body: { parent: input.parent } }),
        input.detail,
      );
    },
  }),
  action({
    ...changes,
    name: "archive_task",
    label: m.integrationsClickUpArchiveTask,
    description:
      "Archive a task, which hides it and keeps everything in it. unarchive_task brings it back. No action deletes a task.",
    fields: { task_id: taskId, list_id: homeList, detail: detail.optional() },
    scope: inList,
    run: (input, call) => setArchived(input, call, true),
  }),
  action({
    ...changes,
    name: "unarchive_task",
    label: m.integrationsClickUpUnarchiveTask,
    description: "Bring an archived task back.",
    fields: { task_id: taskId, list_id: homeList, detail: detail.optional() },
    scope: inList,
    run: (input, call) => setArchived(input, call, false),
  }),
  action({
    ...changes,
    name: "attach_file_to_task",
    label: m.integrationsClickUpAttachFileToTask,
    description: `Attach a file to a task, where everyone who sees the task can open it. Give the file's whole path on the computer your task runs on and its sha256, so the file sent is the one that was approved. Up to ${CLICKUP_FILE_MAX / 1024 / 1024} MB; a file that holds a key or a sign-in is refused.`,
    fields: {
      task_id: taskId,
      list_id: homeList,
      path: z.string().min(2).max(1_024).describe("The file's whole path, such as /work/plan.pdf."),
      sha256: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .describe("The file's sha256 in lowercase, as sha256sum prints it."),
      name: z
        .string()
        .min(1)
        .max(200)
        .refine((value) => !/[\\/\p{Cc}"]/u.test(value), "A file name holds no slash or quote.")
        .describe("The name it gets in ClickUp, when not its own.")
        .optional(),
    },
    check: (input) => {
      const own = input.path.split(/[\\/]/).at(-1) ?? "";
      if (!/^(\/|~\/|[A-Za-z]:[\\/])/.test(input.path) || !own)
        // i18n-exempt: refusal served to the model
        return "Give the file's whole path, from / or ~.";
      if (mayHoldKey(input.path))
        // i18n-exempt: refusal served to the model
        return "That file may hold a key or a sign-in, so it is never attached.";
      return undefined;
    },
    scope: inList,
    run: async (input, call) => {
      const task = await taskInList(call, input);
      const file = await call.localFile(input.path);
      if (mayHoldKey(file.path))
        // i18n-exempt: refusal served to the model
        throw new ClickUpRefusal("That file may hold a key or a sign-in, so it is never attached.");
      if (file.bytes.length > CLICKUP_FILE_MAX)
        throw new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          `The file is ${file.bytes.length} bytes, over the ${CLICKUP_FILE_MAX / 1024 / 1024} MB this action attaches.`,
        );
      if (file.sha256 !== input.sha256)
        throw new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          "The file's sha256 is not the one given, so it changed or is another file. Nothing was sent.",
        );
      const name = input.name ?? file.name;
      const answer = await call.write("POST", `/v2/task/${String(task.id)}/attachment`, {
        file: {
          name,
          type: viewableType(file.bytes)?.type ?? contentTypeOf(name),
          bytes: file.bytes,
        },
      });
      return { task_id: task.id, attachment: attachmentFacts(answer) };
    },
  }),
];
