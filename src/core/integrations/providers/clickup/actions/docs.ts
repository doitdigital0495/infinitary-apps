import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import { IntegrationOutcomeUnknown } from "../../../binding";
import {
  actionsOf,
  besides,
  type ClickUpAction,
  type ClickUpCall,
  ClickUpRefusal,
  pathWith,
  plainRead,
} from "../action";
import { asText, type Json, record } from "../facts";
import {
  anyText,
  cursor,
  docPlace,
  flag,
  id,
  limit,
  moment,
  msOf,
  newName,
  someOf,
  text,
} from "../fields";

const action = actionsOf("docs");
const reads = { effect: "reads" } as const;
// i18n-exempt: served to the model
const docId = id("The Doc's id.");
// i18n-exempt: served to the model
const pageId = id("The page's id, from list_doc_pages.");
const format = z.enum(["text/md", "text/plain"]).describe("Markdown (the default) or plain text.");
const depth = z
  .number()
  .int()
  .min(-1)
  .max(20)
  .describe("How many levels of pages, -1 for all of them.");
const PARENTS = ["TASK", "SPACE", "FOLDER", "LIST", "EVERYTHING", "WORKSPACE"] as const;
const DOC = "/v3/workspaces/{workspace}/docs/{doc_id}";

const onPage = { doc_id: docId, page_id: pageId } as const;
const shared = {
  effect: "changes",
  scope: (input: { doc_id: string }) => docPlace(input.doc_id),
} as const;

/** One edit of a page; ClickUp answers it with no content, so the answer says what was sent. */
async function editPage(
  input: { doc_id: string; page_id: string },
  call: ClickUpCall,
  body: Json,
): Promise<unknown> {
  const answer = await call.write("PUT", pathWith(`${DOC}/pages/{page_id}`, input, call), { body });
  return { doc_id: input.doc_id, page_id: input.page_id, changed: true, ...record(answer) };
}

// i18n-exempt: served to the model
export const docActions: readonly ClickUpAction[] = [
  action({
    ...reads,
    name: "list_docs",
    label: m.integrationsClickUpListDocs,
    description: "The workspace's Docs, or those under one Space, folder, List or task.",
    fields: {
      id: id("Only this Doc.").optional(),
      parent_id: id("Only Docs under this Space, folder, List or task.").optional(),
      parent_type: z
        .union([z.enum(PARENTS), z.string().regex(/^\d{1,2}$/)])
        .describe("What parent_id is.")
        .optional(),
      creator: z.number().int().positive().describe("Only this person's, by user id.").optional(),
      page_id: id("Only the Doc that holds this page.").optional(),
      archived: flag("Only archived Docs.").optional(),
      deleted: flag("Only Docs in the trash.").optional(),
      created_after: moment("Created after").optional(),
      created_before: moment("Created before").optional(),
      cursor: cursor.optional(),
      next_cursor: cursor.optional(),
      limit: limit.optional(),
    },
    run: (input, call) =>
      call.read(`/v3/workspaces/${call.workspace}/docs`, {
        ...besides(input, ["created_after", "created_before"]),
        ...(input.created_after !== undefined
          ? { created_after: msOf(input.created_after, "end") }
          : {}),
        ...(input.created_before !== undefined
          ? { created_before: msOf(input.created_before) }
          : {}),
      }),
  }),
  action({
    ...reads,
    name: "get_doc",
    label: m.integrationsClickUpGetDoc,
    description:
      "One Doc: its name, where it sits and who made it. list_doc_pages answers its pages.",
    fields: { doc_id: docId },
    run: plainRead(DOC),
  }),
  action({
    ...reads,
    name: "list_doc_pages",
    label: m.integrationsClickUpListDocPages,
    description: "A Doc's pages by id and name, each with the pages under it, without their words.",
    fields: {
      doc_id: docId,
      max_page_depth: depth.optional(),
      target_page_id: id("Only this page and those under it.").optional(),
    },
    run: plainRead(`${DOC}/page_listing`),
  }),
  action({
    ...reads,
    name: "read_doc_page",
    label: m.integrationsClickUpReadDocPage,
    description: "The words of one page of a Doc, in Markdown.",
    fields: { ...onPage, content_format: format.optional() },
    run: plainRead(`${DOC}/pages/{page_id}`),
  }),
  action({
    ...reads,
    name: "read_doc_pages",
    label: m.integrationsClickUpReadDocPages,
    description:
      "The words of every page of a Doc, in Markdown. For a long Doc, read a page at a time.",
    fields: { doc_id: docId, max_page_depth: depth.optional(), content_format: format.optional() },
    run: plainRead(`${DOC}/pages`),
  }),
  action({
    effect: "changes",
    name: "create_doc",
    label: m.integrationsClickUpCreateDoc,
    description:
      "Create a Doc in a Space, folder, List or task, or with no parent for the whole workspace. content fills its first page.",
    fields: {
      name: newName,
      parent: z
        .strictObject({ id: id("The parent's id."), type: z.enum(PARENTS) })
        .describe('Where it goes, such as {"id": "901", "type": "LIST"}.')
        .optional(),
      content: text("The first page's words, in Markdown.").optional(),
      page_name: text("The first page's name.", 1_000).optional(),
      type: z.enum(["STANDARD", "WIKI", "MEETING_NOTES"]).optional(),
      visibility: z
        .enum(["PUBLIC", "PRIVATE", "PERSONAL", "HIDDEN"])
        .describe("PUBLIC, for the whole workspace, when left out.")
        .optional(),
    },
    scope: (input) =>
      input.parent
        ? {
            key: `new doc ${input.parent.type} ${input.parent.id}`,
            words: `new Docs in ${input.parent.type.toLowerCase()} ${input.parent.id}`,
          }
        : { key: "new doc", words: "new Docs for the whole workspace" },
    run: async (input, call) => {
      const filled = input.content !== undefined || input.page_name !== undefined;
      const doc = record(
        await call.write("POST", `/v3/workspaces/${call.workspace}/docs`, {
          body: { ...besides(input, ["content", "page_name"]), create_page: !filled },
        }),
      );
      const id = asText(doc.id);
      if (!filled) return doc;
      const made = { ...doc, page: null };
      if (id === null)
        return {
          ...made,
          // i18n-exempt: served to the model
          note: "The Doc was created, and ClickUp did not answer its id, so its first page was not written. Find it with list_docs; do not create it again.",
        };
      try {
        const page = await call.write("POST", `/v3/workspaces/${call.workspace}/docs/${id}/pages`, {
          body: {
            name: input.page_name ?? input.name,
            ...(input.content !== undefined
              ? { content: input.content, content_format: "text/md" }
              : {}),
          },
        });
        return { ...doc, page };
      } catch (error) {
        // The Doc exists by now, so its caller must hear its id rather than a refusal that invites another.
        if (error instanceof IntegrationOutcomeUnknown)
          return {
            ...made,
            // i18n-exempt: served to the model
            note: `Doc ${id} was created. Whether its first page was written is not known: read its pages, and do not create the Doc again.`,
          };
        if (error instanceof ClickUpRefusal)
          return {
            ...made,
            note: `Doc ${id} was created and its first page was not: ${error.message} Add it with create_doc_page; do not create the Doc again.`,
          };
        throw error;
      }
    },
  }),
  action({
    ...shared,
    name: "create_doc_page",
    label: m.integrationsClickUpCreateDocPage,
    description: "Add a page to a Doc, or under another page of it.",
    fields: {
      doc_id: docId,
      name: newName,
      sub_title: anyText("The line under its name.", 1_000).optional(),
      content: anyText("Its words, in Markdown.").optional(),
      content_format: format.optional(),
      parent_page_id: id("The page it goes under.").optional(),
    },
    run: (input, call) =>
      call.write("POST", pathWith(`${DOC}/pages`, input, call), {
        body: besides(input, ["doc_id"]),
      }),
  }),
  action({
    ...shared,
    name: "update_doc_page",
    label: m.integrationsClickUpUpdateDocPage,
    description:
      "Replace the words of a Doc's page, or add before them with content_edit_mode prepend; also move the page or archive it. Replacing loses what was there: read the page first.",
    fields: {
      ...onPage,
      content: anyText("The page's words, in Markdown.").optional(),
      content_edit_mode: z.enum(["replace", "prepend", "append"]).optional(),
      content_format: format.optional(),
      name: newName.optional(),
      sub_title: anyText("The line under its name.", 1_000).optional(),
      parent_page_id: z
        .union([id("The page it goes under."), z.null()])
        .describe("The page it goes under; null for the top of the Doc.")
        .optional(),
      position: z.number().int().min(0).max(10_000).describe("Its place, from 0.").optional(),
      archived: flag("true archives the page, false brings it back.").optional(),
    },
    check: someOf("content", "name", "sub_title", "parent_page_id", "position", "archived"),
    run: (input, call) => editPage(input, call, besides(input, Object.keys(onPage))),
  }),
  action({
    ...shared,
    name: "append_doc_page",
    label: m.integrationsClickUpAppendDocPage,
    description: "Add words to the end of a Doc's page and keep all that was there.",
    fields: {
      ...onPage,
      content: text("The words to add, in Markdown."),
      content_format: format.optional(),
    },
    run: (input, call) =>
      editPage(input, call, {
        ...besides(input, Object.keys(onPage)),
        content_edit_mode: "append",
      }),
  }),
  action({
    ...shared,
    name: "rename_doc_page",
    label: m.integrationsClickUpRenameDocPage,
    description: "Give a Doc's page another name, or another line under it.",
    fields: {
      ...onPage,
      name: newName.optional(),
      sub_title: anyText("The line under its name.", 1_000).optional(),
    },
    check: someOf("name", "sub_title"),
    run: (input, call) => editPage(input, call, besides(input, Object.keys(onPage))),
  }),
];
