import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import { actionsOf, type ClickUpAction, type ClickUpCall, ClickUpRefusal } from "../action";
import { type Json, record } from "../facts";
import {
  anyText,
  dateFields,
  detail,
  durationMs,
  flag,
  given,
  hasTime,
  homeList,
  hours,
  hoursMs,
  id,
  inList,
  newName,
  oneOf,
  settableDate,
  settablePriority,
  someOf,
  taskId,
  text,
  userIds,
} from "../fields";
import { appended, taskInList } from "../reach";
import { changedTask } from "./taskWrites";

const action = actionsOf("task_fields");

type OnTask = { task_id: string; list_id: string; detail?: "facts" | "full" | undefined };

async function put(input: OnTask, call: ClickUpCall, body: Json): Promise<unknown> {
  const task = await taskInList(call, input);
  return changedTask(
    await call.write("PUT", `/v2/task/${String(task.id)}`, { body }),
    input.detail,
  );
}

const onTask = { task_id: taskId, list_id: homeList } as const;
const shared = { effect: "changes", scope: inList } as const;
const fieldId = id("The custom field's id, from list_custom_fields or the task.");

const isEmpty = (value: unknown) =>
  value === null || value === "" || (Array.isArray(value) && value.length === 0);

export const taskFieldActions: readonly ClickUpAction[] = [
  action({
    ...shared,
    name: "rename_task",
    label: m.integrationsClickUpRenameTask,
    description: "Give a task another name.",
    fields: { ...onTask, name: newName, detail: detail.optional() },
    run: (input, call) => put(input, call, { name: input.name }),
  }),
  action({
    ...shared,
    name: "set_task_description",
    label: m.integrationsClickUpSetTaskDescription,
    description:
      "Replace a task's whole description. append_task_description adds to it and keeps the rest.",
    fields: {
      ...onTask,
      markdown_content: anyText("The description in Markdown.").optional(),
      description: anyText("The description as plain text; one space clears it.").optional(),
      detail: detail.optional(),
    },
    check: oneOf("markdown_content", "description"),
    run: (input, call) =>
      put(
        input,
        call,
        input.markdown_content !== undefined
          ? { markdown_content: input.markdown_content }
          : { description: input.description },
      ),
  }),
  action({
    ...shared,
    name: "append_task_description",
    label: m.integrationsClickUpAppendTaskDescription,
    description:
      "Add Markdown to the end of a task's description, under a line with today's date, and keep all that was there.",
    fields: {
      ...onTask,
      markdown_content: text("The Markdown to add."),
      dated: flag("false leaves out the line with today's date.").optional(),
      detail: detail.optional(),
    },
    run: async (input, call) => {
      const task = await taskInList(call, input, { include_markdown_description: true });
      // A task without a description still answers its field, empty: without any, sending would drop text nobody read.
      if (!["markdown_description", "description"].some((key) => key in task))
        throw new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          `ClickUp did not show task ${input.task_id}'s description, so nothing was sent.`,
        );
      return changedTask(
        await call.write("PUT", `/v2/task/${String(task.id)}`, {
          body: {
            markdown_content: appended(
              task.markdown_description ?? task.description,
              input.markdown_content,
              call,
              input.dated !== false,
            ),
          },
        }),
        input.detail,
      );
    },
  }),
  action({
    ...shared,
    name: "set_task_status",
    label: m.integrationsClickUpSetTaskStatus,
    description: "Give a task another status of its List, by name; get_list answers them.",
    fields: {
      ...onTask,
      status: z.string().min(1).max(200),
      detail: detail.optional(),
    },
    run: (input, call) => put(input, call, { status: input.status }),
  }),
  action({
    ...shared,
    name: "set_task_priority",
    label: m.integrationsClickUpSetTaskPriority,
    description: "Set a task's priority, or take it away with null.",
    fields: { ...onTask, priority: settablePriority, detail: detail.optional() },
    run: (input, call) => put(input, call, { priority: input.priority }),
  }),
  action({
    ...shared,
    name: "set_task_assignees",
    label: m.integrationsClickUpSetTaskAssignees,
    description:
      "Add people to a task or take them off, by user id; the others stay. Also its groups and the people who watch it.",
    fields: {
      ...onTask,
      add: userIds.describe("People to assign.").optional(),
      remove: userIds.describe("People to take off.").optional(),
      add_groups: z.array(z.string().min(1).max(100)).min(1).max(50).optional(),
      remove_groups: z.array(z.string().min(1).max(100)).min(1).max(50).optional(),
      add_watchers: userIds.optional(),
      remove_watchers: userIds.optional(),
      detail: detail.optional(),
    },
    check: someOf(
      "add",
      "remove",
      "add_groups",
      "remove_groups",
      "add_watchers",
      "remove_watchers",
    ),
    run: (input, call) => {
      const pair = (name: string, add?: readonly unknown[], rem?: readonly unknown[]) =>
        add || rem ? { [name]: { add: add ?? [], rem: rem ?? [] } } : {};
      return put(input, call, {
        ...pair("assignees", input.add, input.remove),
        ...pair("group_assignees", input.add_groups, input.remove_groups),
        ...pair("watchers", input.add_watchers, input.remove_watchers),
      });
    },
  }),
  action({
    ...shared,
    name: "set_task_start_date",
    label: m.integrationsClickUpSetTaskStartDate,
    description: "Set when a task starts, or clear it with null.",
    fields: {
      ...onTask,
      start_date: settableDate("When it starts"),
      start_date_time: hasTime.optional(),
      detail: detail.optional(),
    },
    run: (input, call) =>
      put(input, call, dateFields("start_date", input.start_date, input.start_date_time)),
  }),
  action({
    ...shared,
    name: "set_task_due_date",
    label: m.integrationsClickUpSetTaskDueDate,
    description: "Set when a task is due, or clear it with null.",
    fields: {
      ...onTask,
      due_date: settableDate("When it is due"),
      due_date_time: hasTime.optional(),
      detail: detail.optional(),
    },
    run: (input, call) =>
      put(input, call, dateFields("due_date", input.due_date, input.due_date_time)),
  }),
  action({
    ...shared,
    name: "set_task_time_estimate",
    label: m.integrationsClickUpSetTaskTimeEstimate,
    description:
      "Set how long a task should take, in milliseconds or in hours, or its sprint points. null clears an estimate.",
    fields: {
      ...onTask,
      time_estimate: z.union([durationMs, z.null()]).optional(),
      hours: hours.optional(),
      points: z.union([z.number().min(0).max(1_000_000), z.null()]).optional(),
      detail: detail.optional(),
    },
    check: (input) =>
      someOf("time_estimate", "hours", "points")(input) ??
      (given(input, ["time_estimate", "hours"]).length > 1
        ? // i18n-exempt: refusal served to the model
          "Give the estimate as time_estimate or as hours, not both."
        : undefined),
    run: (input, call) =>
      put(input, call, {
        ...(input.hours !== undefined ? { time_estimate: hoursMs(input.hours) } : {}),
        ...(input.time_estimate !== undefined ? { time_estimate: input.time_estimate } : {}),
        ...(input.points !== undefined ? { points: input.points } : {}),
      }),
  }),
  action({
    ...shared,
    name: "set_task_type",
    label: m.integrationsClickUpSetTaskType,
    description:
      "Change a task's type, by its id from list_task_types; 0 is a plain task and 1 a milestone.",
    fields: {
      ...onTask,
      custom_item_id: z.union([z.number().int().min(0), z.null()]),
      detail: detail.optional(),
    },
    run: (input, call) => put(input, call, { custom_item_id: input.custom_item_id }),
  }),
  action({
    ...shared,
    name: "set_custom_field",
    label: m.integrationsClickUpSetCustomField,
    description:
      'Set one custom field of a task. A choice takes its option id, labels a list of option ids, a date milliseconds, people or tasks {"add": [...], "rem": [...]}. clear_custom_field empties one.',
    fields: {
      ...onTask,
      field_id: fieldId,
      value: z.json().describe("The value in the form its type takes."),
      value_options: z
        .record(z.string(), z.json())
        .describe('For a date that shows its time: {"time": true}.')
        .optional(),
    },
    check: (input) =>
      isEmpty(input.value)
        ? // i18n-exempt: refusal served to the model
          "An empty value clears the field: use clear_custom_field."
        : undefined,
    run: async (input, call) => {
      const task = await taskInList(call, input);
      const path = `/v2/task/${String(task.id)}/field/${input.field_id}`;
      const answer = await call.write("POST", path, {
        body: {
          value: input.value,
          ...(input.value_options ? { value_options: input.value_options } : {}),
        },
      });
      return { task_id: task.id, field_id: input.field_id, set: true, ...record(answer) };
    },
  }),
  action({
    ...shared,
    name: "clear_custom_field",
    label: m.integrationsClickUpClearCustomField,
    description: "Empty one custom field of a task. The field itself and the task stay.",
    fields: { ...onTask, field_id: fieldId },
    run: async (input, call) => {
      const task = await taskInList(call, input);
      const path = `/v2/task/${String(task.id)}/field/${input.field_id}`;
      const answer = await call.write("DELETE", path);
      return { task_id: task.id, field_id: input.field_id, cleared: true, ...record(answer) };
    },
  }),
];
