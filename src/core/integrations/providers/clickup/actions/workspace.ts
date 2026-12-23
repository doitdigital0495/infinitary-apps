import * as m from "@shared/i18n/messages.generated";
import { actionsOf, type ClickUpAction, type ClickUpCall, plainRead } from "../action";
import { asText, folderPath, type Json, record, records, statusNames } from "../facts";
import { atMostOneOf, flag, id, oneOf, page, text } from "../fields";
import { score, termsOf } from "../match";
import { fewAtATime, unlessRefused } from "../reach";

const action = actionsOf("workspace");
const reads = { effect: "reads" } as const;

// i18n-exempt: served to the model
const spaceId = id("The Space's id.");
// i18n-exempt: served to the model
const folderId = id("The folder's id.");
// i18n-exempt: served to the model
const listId = id("The List's id.");
// i18n-exempt: served to the model
const archived = flag("Answer the archived ones in place of the others.");

type PlacedList = {
  id: string;
  name: string;
  space: { id: string | null; name: unknown };
  folder_path: string[];
  statuses: string[];
};

const spacesOf = async (call: ClickUpCall): Promise<Json[]> =>
  records(record(await call.read(`/v2/team/${call.workspace}/space`, { archived: false })).spaces);

/** A Space's Lists: its own, then its folders'. */
async function listsOf(call: ClickUpCall, space: Json): Promise<{ list: Json; path: string[] }[]> {
  const [own, folders] = await Promise.all([
    call.read(`/v2/space/${space.id}/list`, { archived: false }),
    call.read(`/v2/space/${space.id}/folder`, { archived: false }),
  ]);
  return [
    ...records(record(own).lists).map((list) => ({ list, path: [] as string[] })),
    ...records(record(folders).folders).flatMap((folder) =>
      records(folder.lists).map((list) => ({ list, path: folderPath(folder) })),
    ),
  ];
}

/** Every List of the workspace with its folder and statuses; one that comes without its statuses is read by itself. */
async function workspaceLists(call: ClickUpCall): Promise<PlacedList[]> {
  const perSpace = await fewAtATime(await spacesOf(call), async (space) => ({
    space,
    lists: await listsOf(call, space),
  }));
  const placed = perSpace.flatMap(({ space, lists }) => lists.map((one) => ({ space, ...one })));
  return fewAtATime(placed, async ({ space, list, path }) => {
    const whole =
      Array.isArray(list.statuses) && list.statuses.length > 0 && typeof list.name === "string"
        ? list
        : record(await call.read(`/v2/list/${list.id}`));
    return {
      id: String(list.id),
      name: String(whole.name ?? list.name ?? ""),
      space: { id: asText(space.id), name: space.name },
      folder_path: path,
      statuses: statusNames(whole.statuses),
    };
  });
}

/** Up to this many Spaces answer with everything in them; more answer by name alone. */
const SPACES_IN_FULL = 5;

async function spaceTree(call: ClickUpCall, space: Json): Promise<Json> {
  const [own, folders, docs] = await Promise.all([
    call.read(`/v2/space/${space.id}/list`, { archived: false }),
    call.read(`/v2/space/${space.id}/folder`, { archived: false }),
    unlessRefused(
      call.read(`/v3/workspaces/${call.workspace}/docs`, { parent_id: String(space.id) }),
    ),
  ]);
  const listFacts = (list: Json) => ({
    id: list.id,
    name: list.name,
    task_count: list.task_count ?? null,
    archived: list.archived === true,
    private: list.private === true,
  });
  return {
    ...spaceFacts(space),
    lists: records(record(own).lists).map(listFacts),
    folders: records(record(folders).folders).map((folder) => ({
      id: folder.id,
      name: folder.name,
      hidden: folder.hidden === true,
      archived: folder.archived === true,
      lists: records(folder.lists).map(listFacts),
    })),
    docs: records(record(docs).docs).map((doc) => ({ id: doc.id, name: doc.name })),
  };
}

const spaceFacts = (space: Json) => ({
  id: asText(space.id),
  name: space.name,
  private: space.private === true,
  archived: space.archived === true,
  statuses: statusNames(space.statuses),
});

// i18n-exempt: served to the model
export const workspaceActions: readonly ClickUpAction[] = [
  action({
    ...reads,
    name: "get_current_user",
    label: m.integrationsClickUpGetCurrentUser,
    description: "Who the ClickUp token belongs to: id, name and time zone.",
    fields: {},
    run: plainRead("/v2/user"),
  }),
  action({
    ...reads,
    name: "list_workspaces",
    label: m.integrationsClickUpListWorkspaces,
    description:
      "The workspaces the token reaches, with their members' ids and names. This row answers for its own workspace.",
    fields: {},
    run: plainRead("/v2/team"),
  }),
  action({
    ...reads,
    name: "list_spaces",
    label: m.integrationsClickUpListSpaces,
    description: "The workspace's Spaces with their statuses and features.",
    fields: { archived: archived.optional() },
    run: plainRead("/v2/team/{workspace}/space"),
  }),
  action({
    ...reads,
    name: "get_space",
    label: m.integrationsClickUpGetSpace,
    description: "One Space: its name, statuses, members and features.",
    fields: { space_id: spaceId },
    run: plainRead("/v2/space/{space_id}"),
  }),
  action({
    ...reads,
    name: "search_spaces",
    label: m.integrationsClickUpSearchSpaces,
    description: `Find Spaces by name or id, small spelling slips included. Up to ${SPACES_IN_FULL} matches answer with their folders, Lists and Docs; more, or no query, answer the Spaces alone.`,
    fields: {
      query: text("Words of the name, or an id. Leave out for every Space.", 200).optional(),
      archived: flag("Also search archived Spaces.").optional(),
    },
    run: async (input, call) => {
      const spaces = await spacesOf(call);
      if (input.archived)
        spaces.push(
          ...records(
            record(await call.read(`/v2/team/${call.workspace}/space`, { archived: true })).spaces,
          ),
        );
      const terms = termsOf(input.query ?? "");
      if (terms.length === 0) return { spaces: spaces.map(spaceFacts) };
      const found = spaces
        .map((space) => ({
          space,
          fit: score(terms, [
            { text: String(space.name ?? ""), weight: 1 },
            { text: String(space.id ?? ""), weight: 1 },
          ]),
        }))
        .filter((one) => one.fit > 0)
        .sort((a, b) => b.fit - a.fit)
        .map((one) => one.space);
      return {
        spaces:
          found.length <= SPACES_IN_FULL
            ? await fewAtATime(found, (space) => spaceTree(call, space), 2)
            : found.map(spaceFacts),
      };
    },
  }),
  action({
    ...reads,
    name: "list_folders",
    label: m.integrationsClickUpListFolders,
    description: "A Space's folders with the Lists in them.",
    fields: { space_id: spaceId, archived: archived.optional() },
    run: plainRead("/v2/space/{space_id}/folder"),
  }),
  action({
    ...reads,
    name: "get_folder",
    label: m.integrationsClickUpGetFolder,
    description: "One folder: its Lists, statuses, Space and the folder it is in.",
    fields: {
      folder_id: folderId,
      include_subfolders: flag("Also answer the folders inside it.").optional(),
    },
    run: plainRead("/v2/folder/{folder_id}"),
  }),
  action({
    ...reads,
    name: "list_lists",
    label: m.integrationsClickUpListLists,
    description:
      "The Lists in a folder, or those straight in a Space. Give folder_id or space_id. list_workspace_lists answers every List at once.",
    fields: {
      folder_id: folderId.optional(),
      space_id: spaceId.optional(),
      archived: archived.optional(),
    },
    check: oneOf("folder_id", "space_id"),
    run: (input, call) =>
      input.folder_id !== undefined
        ? plainRead("/v2/folder/{folder_id}/list")(input, call)
        : plainRead("/v2/space/{space_id}/list")(input, call),
  }),
  action({
    ...reads,
    name: "list_workspace_lists",
    label: m.integrationsClickUpListWorkspaceLists,
    description:
      "Every List in the workspace that is not archived: id, name, Space, folder_path (the folder's name, empty when it is in none) and its statuses in order.",
    fields: {},
    run: async (_input, call) => ({ lists: await workspaceLists(call) }),
  }),
  action({
    ...reads,
    name: "get_list",
    label: m.integrationsClickUpGetList,
    description:
      "One List as ClickUp answers it, with its description in Markdown, statuses, folder and Space, plus folder_path, and space_tags, the tags its tasks can carry.",
    fields: {
      list_id: listId,
      include_markdown_description: flag("true unless you say false.").optional(),
      include_space_tags: flag("true unless you say false.").optional(),
    },
    run: async (input, call) => {
      const list = record(
        await call.read(`/v2/list/${input.list_id}`, {
          include_markdown_description: input.include_markdown_description ?? true,
        }),
      );
      const space = record(list.space).id;
      const tags =
        input.include_space_tags !== false && space !== undefined
          ? await unlessRefused(call.read(`/v2/space/${space}/tag`))
          : undefined;
      return {
        ...list,
        folder_path: folderPath(list.folder),
        ...(tags ? { space_tags: records(record(tags).tags).map((tag) => tag.name) } : {}),
      };
    },
  }),
  action({
    ...reads,
    name: "list_custom_fields",
    label: m.integrationsClickUpListCustomFields,
    description:
      "The custom fields a List's tasks can carry, each with its id, type and type_config.options, whose ids set_custom_field takes. Give list_id, folder_id or space_id; give none for the fields kept on the whole workspace.",
    fields: {
      list_id: listId.optional(),
      folder_id: folderId.optional(),
      space_id: spaceId.optional(),
      include_applied_objects: flag("Also answer which task types each field is for.").optional(),
    },
    check: atMostOneOf("list_id", "folder_id", "space_id"),
    run: (input, call) => {
      if (input.list_id !== undefined) return plainRead("/v2/list/{list_id}/field")(input, call);
      if (input.folder_id !== undefined)
        return plainRead("/v2/folder/{folder_id}/field")(input, call);
      if (input.space_id !== undefined) return plainRead("/v2/space/{space_id}/field")(input, call);
      return plainRead("/v2/team/{workspace}/field")(input, call);
    },
  }),
  action({
    ...reads,
    name: "list_space_tags",
    label: m.integrationsClickUpListSpaceTags,
    description: "The tags a Space's tasks can carry, with their colors.",
    fields: { space_id: spaceId },
    run: plainRead("/v2/space/{space_id}/tag"),
  }),
  action({
    ...reads,
    name: "list_task_types",
    label: m.integrationsClickUpListTaskTypes,
    description: "The workspace's own task types; set_task_type takes their ids.",
    fields: {},
    run: plainRead("/v2/team/{workspace}/custom_item"),
  }),
  action({
    ...reads,
    name: "list_task_templates",
    label: m.integrationsClickUpListTaskTemplates,
    description: "The workspace's task templates; create_task_from_template takes their ids.",
    fields: { page: page.optional() },
    run: (input, call) =>
      call.read(`/v2/team/${call.workspace}/taskTemplate`, { page: input.page ?? 0 }),
  }),
  action({
    ...reads,
    name: "list_task_members",
    label: m.integrationsClickUpListTaskMembers,
    description: "The people a task was shared with directly.",
    fields: { task_id: id("The task's id.") },
    run: plainRead("/v2/task/{task_id}/member"),
  }),
  action({
    ...reads,
    name: "list_list_members",
    label: m.integrationsClickUpListListMembers,
    description: "The people a List was shared with directly.",
    fields: { list_id: listId },
    run: plainRead("/v2/list/{list_id}/member"),
  }),
];
