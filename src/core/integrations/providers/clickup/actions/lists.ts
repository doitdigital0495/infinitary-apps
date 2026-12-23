import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import {
  actionsOf,
  besides,
  type ClickUpAction,
  type ClickUpCall,
  ClickUpRefusal,
} from "../action";
import { asText, folderPath, record } from "../facts";
import {
  anyText,
  dateFields,
  flag,
  folderPlace,
  hasTime,
  id,
  listPlace,
  newName,
  oneOf,
  priority,
  settableDate,
  settablePriority,
  someOf,
  spacePlace,
  text,
  userId,
} from "../fields";
import { appended } from "../reach";

const action = actionsOf("folders_lists");
const changes = { effect: "changes" } as const;
// i18n-exempt: served to the model
const listId = id("The List's id.");
// i18n-exempt: served to the model
const markdown = anyText("The description in Markdown.");
// i18n-exempt: served to the model
const color = anyText("The List's color, such as red or none; ClickUp calls it the status.", 50);

const place = (input: { folder_id?: string | undefined; space_id?: string | undefined }) =>
  input.folder_id !== undefined ? folderPlace(input.folder_id) : spacePlace(String(input.space_id));

/** A List as ClickUp answered a change of it, with the folder it sits in. */
async function putList(call: ClickUpCall, listId: string, body: Record<string, unknown>) {
  const list = record(await call.write("PUT", `/v2/list/${listId}`, { body }));
  return { ...list, id: asText(list.id) ?? listId, folder_path: folderPath(list.folder) };
}

// i18n-exempt: served to the model
export const listActions: readonly ClickUpAction[] = [
  action({
    ...changes,
    name: "create_folder",
    label: m.integrationsClickUpCreateFolder,
    description: "Create a folder in a Space, or inside another folder with parent_folder_id.",
    fields: {
      space_id: id("The Space to create it in."),
      name: newName,
      parent_folder_id: id("The folder to create it inside.").optional(),
    },
    scope: (input) => spacePlace(input.space_id),
    run: (input, call) =>
      call.write("POST", `/v2/space/${input.space_id}/folder`, {
        body: besides(input, ["space_id"]),
      }),
  }),
  action({
    ...changes,
    name: "rename_folder",
    label: m.integrationsClickUpRenameFolder,
    description: "Give a folder another name.",
    fields: { folder_id: id("The folder's id."), name: newName },
    scope: (input) => folderPlace(input.folder_id),
    run: (input, call) =>
      call.write("PUT", `/v2/folder/${input.folder_id}`, { body: { name: input.name } }),
  }),
  action({
    ...changes,
    name: "create_list",
    label: m.integrationsClickUpCreateList,
    description: "Create a List in a folder, or straight in a Space. Give folder_id or space_id.",
    fields: {
      folder_id: id("The folder to create it in.").optional(),
      space_id: id("The Space to create it in, outside any folder.").optional(),
      name: newName,
      markdown_content: markdown.optional(),
      content: anyText("The description as plain text.").optional(),
      due_date: settableDate("When the List is due").optional(),
      due_date_time: hasTime.optional(),
      priority: priority.optional(),
      assignee: userId.describe("The id of the person the List is for.").optional(),
      status: color.optional(),
    },
    check: oneOf("folder_id", "space_id"),
    scope: place,
    run: (input, call) =>
      call.write(
        "POST",
        input.folder_id !== undefined
          ? `/v2/folder/${input.folder_id}/list`
          : `/v2/space/${input.space_id}/list`,
        {
          body: {
            ...besides(input, ["folder_id", "space_id", "due_date", "due_date_time"]),
            ...dateFields("due_date", input.due_date, input.due_date_time),
          },
        },
      ),
  }),
  action({
    ...changes,
    name: "rename_list",
    label: m.integrationsClickUpRenameList,
    description: "Give a List another name.",
    fields: { list_id: listId, name: newName },
    scope: (input) => listPlace(input.list_id),
    run: (input, call) => putList(call, input.list_id, { name: input.name }),
  }),
  action({
    ...changes,
    name: "update_list_description",
    label: m.integrationsClickUpUpdateListDescription,
    description:
      "Replace a List's whole description. append_list_description adds to it and keeps the rest.",
    fields: {
      list_id: listId,
      markdown_content: markdown.optional(),
      content: anyText("The description as plain text.").optional(),
    },
    check: oneOf("markdown_content", "content"),
    scope: (input) => listPlace(input.list_id),
    run: (input, call) => putList(call, input.list_id, besides(input, ["list_id"])),
  }),
  action({
    ...changes,
    name: "append_list_description",
    label: m.integrationsClickUpAppendListDescription,
    description:
      "Add Markdown to the end of a List's description, under a line with today's date, and keep all that was there.",
    fields: {
      list_id: listId,
      markdown_content: text("The Markdown to add."),
      dated: flag("false leaves out the line with today's date.").optional(),
    },
    scope: (input) => listPlace(input.list_id),
    run: async (input, call) => {
      const now = record(
        await call.read(`/v2/list/${input.list_id}`, { include_markdown_description: true }),
      );
      // A List without a description still answers its field, empty: without any, sending would drop text nobody read.
      if (!["markdown_content", "markdown_description", "content"].some((key) => key in now))
        throw new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          `ClickUp did not show List ${input.list_id}'s description, so nothing was sent.`,
        );
      return putList(call, input.list_id, {
        markdown_content: appended(
          now.markdown_content ?? now.markdown_description ?? now.content,
          input.markdown_content,
          call,
          input.dated !== false,
        ),
      });
    },
  }),
  action({
    ...changes,
    name: "set_list_details",
    label: m.integrationsClickUpSetListDetails,
    description: "Set a List's due date, priority, person or color. Give at least one.",
    fields: {
      list_id: listId,
      due_date: settableDate("When the List is due").optional(),
      due_date_time: hasTime.optional(),
      priority: settablePriority.optional(),
      assignee: z
        .union([userId, z.string().min(1).max(40)])
        .describe("The id of the person the List is for.")
        .optional(),
      status: color.optional(),
      unset_status: flag("true takes the List's color away.").optional(),
    },
    check: someOf("due_date", "due_date_time", "priority", "assignee", "status", "unset_status"),
    scope: (input) => listPlace(input.list_id),
    run: (input, call) =>
      putList(call, input.list_id, {
        ...besides(input, ["list_id", "due_date", "due_date_time"]),
        ...dateFields("due_date", input.due_date, input.due_date_time),
      }),
  }),
];
