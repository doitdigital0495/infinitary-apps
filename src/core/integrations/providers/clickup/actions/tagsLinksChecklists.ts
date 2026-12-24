import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import {
  actionsOf,
  besides,
  type ClickUpAction,
  type ClickUpCall,
  ClickUpRefusal,
} from "../action";
import { checklistFacts, type Json, record, records } from "../facts";
import {
  flag,
  homeList,
  id,
  inList,
  newName,
  oneOf,
  someOf,
  spacePlace,
  taskId,
  text,
  userId,
} from "../fields";
import { sameTag, spaceTag, taskInList } from "../reach";

const action = actionsOf("tags_links_checklists");
const shared = { effect: "changes", scope: inList } as const;
const onTask = { task_id: taskId, list_id: homeList } as const;
// i18n-exempt: served to the model
const checklistId = id("The checklist's id, from get_task.");
// i18n-exempt: served to the model
const itemId = id("The checklist item's id, from get_task.");
const onChecklist = { ...onTask, checklist_id: checklistId } as const;
const onItem = { ...onChecklist, checklist_item_id: itemId } as const;
// i18n-exempt: served to the model
const tagName = text("The tag's name.", 100);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const tagsOf = (task: Json) => records(task.tags).map((tag) => String(tag.name ?? ""));

/** A tag's own path. A slash in a name would read as another path, so ClickUp's own page is the way there. */
function tagPath(task: Json, tag: string): string {
  if (/[\\/]/.test(tag))
    throw new ClickUpRefusal(
      // i18n-exempt: refusal served to the model
      `The tag ${JSON.stringify(tag)} holds a slash, which ClickUp's API takes in no address, so nothing was sent.`,
    );
  return `/v2/task/${String(task.id)}/tag/${encodeURIComponent(tag)}`;
}

/** The task, once the checklist named with it, and the item in that, are found on it. */
async function checklistOn(
  call: ClickUpCall,
  input: { task_id: string; list_id: string; checklist_id: string; checklist_item_id?: string },
): Promise<Json> {
  const task = await taskInList(call, input);
  const checklist = records(task.checklists).find((one) => one.id === input.checklist_id);
  if (!checklist)
    throw new ClickUpRefusal(
      // i18n-exempt: refusal served to the model
      `Task ${input.task_id} has no checklist ${input.checklist_id}, so nothing was sent. get_task answers its checklists.`,
    );
  const holds = (items: Json[]): boolean =>
    items.some((item) => item.id === input.checklist_item_id || holds(records(item.children)));
  if (input.checklist_item_id !== undefined && !holds(records(checklist.items)))
    throw new ClickUpRefusal(
      // i18n-exempt: refusal served to the model
      `Checklist ${input.checklist_id} has no item ${input.checklist_item_id}, so nothing was sent. get_task answers its items.`,
    );
  return task;
}

const checklistAnswer = (answer: unknown): unknown => {
  const { checklist } = record(answer);
  return checklist ? { checklist: checklistFacts(checklist) } : answer;
};
const itemPath = (input: { checklist_id: string; checklist_item_id: string }) =>
  `/v2/checklist/${input.checklist_id}/checklist_item/${input.checklist_item_id}`;

// i18n-exempt: served to the model
export const tagLinkChecklistActions: readonly ClickUpAction[] = [
  action({
    effect: "changes",
    name: "create_space_tag",
    label: m.integrationsClickUpCreateSpaceTag,
    description:
      "Make a tag a Space's tasks can carry. A name the Space has already, in any case, sends nothing.",
    fields: {
      space_id: id("The Space's id."),
      name: tagName,
      tag_fg: hex.describe("The text's color, such as #FFFFFF.").optional(),
      tag_bg: hex.describe("The background's color, such as #7B68EE.").optional(),
    },
    scope: (input) => spacePlace(input.space_id),
    run: async (input, call) => {
      const path = `/v2/space/${input.space_id}/tag`;
      const known = tagsOf(record(await call.read(path))).find((tag) => sameTag(tag, input.name));
      if (known !== undefined) return { tag: known, already_there: true };
      await call.write("POST", path, { body: { tag: besides(input, ["space_id"]) } });
      return { tag: input.name, created: true };
    },
  }),
  action({
    ...shared,
    name: "add_tag",
    label: m.integrationsClickUpAddTag,
    description:
      "Put a tag of the Space on a task, in any case. A tag the Space does not have is refused with the ones it has.",
    fields: { ...onTask, tag: tagName },
    run: async (input, call) => {
      const task = await taskInList(call, input);
      const carried = tagsOf(task).find((tag) => sameTag(tag, input.tag));
      if (carried !== undefined) return { task_id: task.id, tag: carried, already_there: true };
      const space = record(task.space).id;
      if (space === undefined)
        throw new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          `ClickUp did not say which Space task ${input.task_id} is in, so its tags are not known. Nothing was sent.`,
        );
      const tag = await spaceTag(call, String(space), input.tag);
      await call.write("POST", tagPath(task, tag));
      return { task_id: task.id, tag, added: true };
    },
  }),
  action({
    ...shared,
    name: "remove_tag",
    label: m.integrationsClickUpRemoveTag,
    description: "Take a tag off a task, in any case. The tag itself stays in the Space.",
    fields: { ...onTask, tag: tagName },
    run: async (input, call) => {
      const task = await taskInList(call, input);
      const carried = tagsOf(task).find((tag) => sameTag(tag, input.tag));
      if (carried === undefined) return { task_id: task.id, tag: input.tag, was_not_there: true };
      await call.write("DELETE", tagPath(task, carried));
      return { task_id: task.id, tag: carried, removed: true };
    },
  }),
  action({
    ...shared,
    name: "add_dependency",
    label: m.integrationsClickUpAddDependency,
    description:
      "Make a task wait on another (depends_on), or make another wait on it (dependency_of). Give one.",
    fields: {
      ...onTask,
      depends_on: id("The task that must be done first.").optional(),
      dependency_of: id("The task that waits on this one.").optional(),
    },
    check: oneOf("depends_on", "dependency_of"),
    run: async (input, call) => {
      const task = await taskInList(call, input);
      const body = besides(input, ["task_id", "list_id"]);
      await call.write("POST", `/v2/task/${String(task.id)}/dependency`, { body });
      return { task_id: task.id, ...body, added: true };
    },
  }),
  action({
    ...shared,
    name: "remove_dependency",
    label: m.integrationsClickUpRemoveDependency,
    description:
      "End one waiting between two tasks: depends_on or dependency_of, as get_task's waiting_on and blocking show it.",
    fields: {
      ...onTask,
      depends_on: id("The task this one waits on.").optional(),
      dependency_of: id("The task that waits on this one.").optional(),
    },
    check: oneOf("depends_on", "dependency_of"),
    run: async (input, call) => {
      const task = await taskInList(call, input);
      const query = besides(input, ["task_id", "list_id"]);
      await call.write("DELETE", `/v2/task/${String(task.id)}/dependency`, { query });
      return { task_id: task.id, ...query, removed: true };
    },
  }),
  action({
    ...shared,
    name: "link_tasks",
    label: m.integrationsClickUpLinkTasks,
    description: "Link a task to another, with neither waiting on the other.",
    fields: { ...onTask, links_to: id("The other task's id.") },
    run: async (input, call) => {
      const task = await taskInList(call, input);
      await call.write("POST", `/v2/task/${String(task.id)}/link/${input.links_to}`);
      return { task_id: task.id, links_to: input.links_to, linked: true };
    },
  }),
  action({
    ...shared,
    name: "unlink_tasks",
    label: m.integrationsClickUpUnlinkTasks,
    description: "Take away the link between two tasks. Both tasks stay.",
    fields: { ...onTask, links_to: id("The other task's id.") },
    run: async (input, call) => {
      const task = await taskInList(call, input);
      await call.write("DELETE", `/v2/task/${String(task.id)}/link/${input.links_to}`);
      return { task_id: task.id, links_to: input.links_to, unlinked: true };
    },
  }),
  action({
    ...shared,
    name: "create_checklist",
    label: m.integrationsClickUpCreateChecklist,
    description: "Add an empty checklist to a task; add_checklist_item fills it.",
    fields: { ...onTask, name: newName },
    run: async (input, call) => {
      const task = await taskInList(call, input);
      return checklistAnswer(
        await call.write("POST", `/v2/task/${String(task.id)}/checklist`, {
          body: { name: input.name },
        }),
      );
    },
  }),
  action({
    ...shared,
    name: "rename_checklist",
    label: m.integrationsClickUpRenameChecklist,
    description: "Give a checklist another name, or another place among the task's checklists.",
    fields: {
      ...onChecklist,
      name: newName.optional(),
      position: z.number().int().min(0).max(1_000).describe("Its place, from 0.").optional(),
    },
    check: someOf("name", "position"),
    run: async (input, call) => {
      await checklistOn(call, input);
      return checklistAnswer(
        await call.write("PUT", `/v2/checklist/${input.checklist_id}`, {
          body: besides(input, ["task_id", "list_id", "checklist_id"]),
        }),
      );
    },
  }),
  action({
    ...shared,
    name: "add_checklist_item",
    label: m.integrationsClickUpAddChecklistItem,
    description: "Add a line to a checklist, for a person if you name one.",
    fields: {
      ...onChecklist,
      name: newName,
      assignee: userId.describe("The id of the person it is for.").optional(),
    },
    run: async (input, call) => {
      await checklistOn(call, input);
      return checklistAnswer(
        await call.write("POST", `/v2/checklist/${input.checklist_id}/checklist_item`, {
          body: besides(input, ["task_id", "list_id", "checklist_id"]),
        }),
      );
    },
  }),
  action({
    ...shared,
    name: "edit_checklist_item",
    label: m.integrationsClickUpEditChecklistItem,
    description:
      "Change a checklist line's words, the person it is for, or the line it sits under; null takes the person or the parent away.",
    fields: {
      ...onItem,
      name: newName.optional(),
      assignee: z.union([userId, z.null()]).optional(),
      parent: z.union([itemId, z.null()]).optional(),
    },
    check: someOf("name", "assignee", "parent"),
    run: async (input, call) => {
      await checklistOn(call, input);
      return checklistAnswer(
        await call.write("PUT", itemPath(input), {
          body: besides(input, Object.keys(onItem)),
        }),
      );
    },
  }),
  action({
    ...shared,
    name: "tick_checklist_item",
    label: m.integrationsClickUpTickChecklistItem,
    description: "Tick a checklist line, or untick it with resolved: false.",
    fields: { ...onItem, resolved: flag("true unless you say false.").optional() },
    run: async (input, call) => {
      await checklistOn(call, input);
      return checklistAnswer(
        await call.write("PUT", itemPath(input), { body: { resolved: input.resolved !== false } }),
      );
    },
  }),
  action({
    ...shared,
    name: "delete_checklist_item",
    label: m.integrationsClickUpDeleteChecklistItem,
    description: "Delete one line of a checklist. ClickUp keeps no copy.",
    startsOff: true,
    fields: onItem,
    run: async (input, call) => {
      await checklistOn(call, input);
      await call.write("DELETE", itemPath(input));
      return { checklist_id: input.checklist_id, deleted: input.checklist_item_id };
    },
  }),
  action({
    ...shared,
    name: "delete_checklist",
    label: m.integrationsClickUpDeleteChecklist,
    description: "Delete a checklist and every line in it. ClickUp keeps no copy.",
    startsOff: true,
    fields: onChecklist,
    run: async (input, call) => {
      await checklistOn(call, input);
      await call.write("DELETE", `/v2/checklist/${input.checklist_id}`);
      return { task_id: input.task_id, deleted: input.checklist_id };
    },
  }),
];
