import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COMMENT,
  COMMENT_BY_KIM,
  comment,
  DOC,
  FIELD_LABELS,
  FIELD_STAGE,
  KIM,
  LIST,
  LIST_TWO,
  PAGE,
  Reply,
  SAM,
  type Seen,
  TASK,
  TASK_TWO,
  task,
  VIEW,
} from "../../../../../tests/helpers/clickupStandIn";
import {
  type Asked,
  type ConnectedClickUp,
  connectedClickUp,
} from "../../../../../tests/helpers/connectedClickUp";

/**
 * The separate ClickUp server a person ran beside the app, because the
 * built-in row could not do its work, had 26 actions. The accepted plan
 * replaces each, and the facts its answers were relied on for stay: folder
 * ancestry, exact times in milliseconds and option ids.
 */

const FILE = Buffer.from("%PDF-1.4 the plan");
/** sha256 of `%PDF-1.4 the plan`, as sha256sum prints it. */
const FILE_SHA = "371eafd1477d4c0ca79840d00516eecd672db3469a0efd423e4d11602c7c878a";

let clickup: ConnectedClickUp;
beforeAll(async () => {
  clickup = await connectedClickUp({
    localFile: async () => ({
      name: "plan.pdf",
      path: "/work/plan.pdf",
      bytes: FILE,
      sha256: FILE_SHA,
    }),
  });
});
afterAll(() => clickup.close());
beforeEach(() => clickup.forget());

const ask = async (action: string, input: unknown): Promise<Asked> => {
  const answer = await clickup.ask(action, input);
  expect(answer.refused, `${action}: ${answer.text}`).toBeUndefined();
  return answer;
};
const onTask = { task_id: TASK, list_id: LIST };
const writes = (): Seen[] => clickup.seen.filter((one) => one.method !== "GET");
const written = () => writes().map((one) => [one.line, one.body]);

/** A task whose fields have a value and one that has none, as ClickUp sends every field of the List. */
const EXACT = {
  id: TASK,
  status: "in review",
  list: { id: LIST, name: "Launch" },
  folder_path: ["Marketing"],
  due_date: "1797940800000",
  date_created: "1797400000123",
  date_updated: "1797500000456",
  tags: ["Launch"],
};
const HAS_FIELDS = [
  // ClickUp answers the chosen option as its position, 1.
  expect.objectContaining({ field_id: FIELD_STAGE, value: "opt-live" }),
  expect.objectContaining({ field_id: FIELD_LABELS, value: ["lab-mail"] }),
];

const REPLACED: Record<string, () => Promise<void>> = {
  async get_task_by_id() {
    clickup.answers[`GET /v2/task/${TASK}`] = task(TASK, {
      subtasks: [{ id: "86c1sub1" }, { id: "86c1sub2" }],
      attachments: [
        {
          id: "a-1.pdf",
          title: "proof.pdf",
          size: 3,
          mimetype: "application/pdf",
          date: "1797550000111",
          url: `${clickup.url}/files/a-1.pdf`,
        },
      ],
    });
    clickup.answers["GET /files/a-1.pdf"] = new Reply(200, Buffer.from("pdf"));
    clickup.answers[`GET /v2/task/${TASK}/comment`] = {
      comments: [comment(COMMENT_BY_KIM, KIM, { reply_count: 1 }), comment(COMMENT, SAM)],
    };
    clickup.answers[`GET /v2/comment/${COMMENT_BY_KIM}/reply`] = {
      comments: [comment("90100099", SAM, { comment_text: "Thanks", date: "1797600001000" })],
    };
    const { facts } = await ask("get_task", { task_id: TASK });
    expect(facts).toMatchObject({
      ...EXACT,
      name: "Write the launch page",
      description: "First draft",
      subtasks: ["86c1sub1", "86c1sub2"],
      attachments: [{ id: "a-1.pdf", name: "proof.pdf", date: "1797550000111" }],
      checklists: [{ name: "Before launch", items: [{ name: "Proofread", resolved: false }] }],
      time_estimate: 5_400_000,
      time_spent: 1_800_000,
    });
    const comments = await ask("list_task_comments", { task_id: TASK });
    expect(comments.facts).toMatchObject({
      comments: [
        {
          id: COMMENT_BY_KIM,
          text: "Looks good",
          user: { id: 8, username: "Kim" },
          date: "1797600000789",
          replies: [{ text: "Thanks", date: "1797600001000" }],
        },
        { id: COMMENT },
      ],
    });
    await ask("save_task_attachment", { task_id: TASK, attachment_id: "a-1.pdf" });
    expect(clickup.saved.at(-1)).toEqual({ taskId: "task-1", name: "proof.pdf", text: "pdf" });
    const status = await ask("get_time_in_status", { task_id: TASK });
    expect(status.facts).toMatchObject({
      current_status: {
        status: "in review",
        total_time: { by_minute: 90, since: "1797500000456" },
      },
    });
  },

  async get_task_structured() {
    const { facts } = await ask("get_task", { task_id: TASK, comments: 5 });
    expect(facts).toMatchObject({
      ...EXACT,
      parent: null,
      archived: false,
      fields: HAS_FIELDS,
      waiting_on: ["86c1first"],
      blocking: ["86c1after"],
      linked: ["86c1linked"],
      subtasks: [],
      field_options: {
        [FIELD_STAGE]: [
          { id: "opt-draft", label: "Draft" },
          { id: "opt-live", label: "Live" },
        ],
        [FIELD_LABELS]: [
          { id: "lab-web", label: "Web" },
          { id: "lab-mail", label: "Mail" },
        ],
      },
      comments: [
        { id: COMMENT_BY_KIM, date: "1797600000789" },
        { id: COMMENT, date: "1797600000789" },
      ],
    });
    // ClickUp gives a hidden folder to a List that sits straight in its Space.
    clickup.answers[`GET /v2/task/${TASK}`] = task(TASK, {
      folder: { id: "71", name: "hidden", hidden: true },
    });
    // Without a list of its own and an answer that is not this parent's, how many subtasks it has is not known.
    clickup.answers["GET /v2/team/42/task"] = { tasks: [task("86c1other")] };
    const bare = await ask("get_task", { task_id: TASK });
    expect(bare.facts).toMatchObject({ folder_path: [], subtasks: null, subtasks_count: null });
  },

  async search_tasks() {
    clickup.answers["GET /v2/team/42/task"] = {
      tasks: [
        task("86c1aaa1", { name: "Order paper" }),
        task("86c1aaa2", { name: "Launch the newsletter", tags: [] }),
        task("86c1aaa3", { name: "Newsletter", list: { id: LIST_TWO, name: "Press" }, tags: [] }),
      ],
      last_page: true,
    };
    // One slip in a word, and the task with both words first.
    const { facts } = await ask("search_tasks", { query: "newsleter launch" });
    expect((facts.tasks as { id: string }[]).map((one) => one.id)[0]).toBe("86c1aaa2");
    expect(facts).toMatchObject({ searched_all: true });
    expect((facts.tasks as object[])[0]).toMatchObject({
      status: "in review",
      folder_path: ["Marketing"],
      date_updated: "1797500000456",
      list: { id: LIST },
    });
    clickup.answers["GET /v2/task/86c1old9"] = task("86c1old9", { name: "From last year" });
    const byId = await ask("search_tasks", { query: "86c1old9" });
    expect(byId.facts).toMatchObject({ tasks: [{ id: "86c1old9", name: "From last year" }] });
  },

  async create_task() {
    clickup.answers[`POST /v2/list/${LIST}/task`] = task("86c1new1", { name: "Print flyers" });
    const made = await ask("create_task", {
      list_id: LIST,
      name: "Print flyers",
      markdown_content: "Two sides",
      tags: ["Launch"],
      due_date: "2026-12-22",
      time_estimate_hours: 1.5,
    });
    expect(made.facts).toMatchObject({ id: "86c1new1", folder_path: ["Marketing"] });
    await ask("create_subtask", { list_id: LIST, parent: TASK, name: "Pick the paper" });
    expect(written()).toEqual([
      [
        "POST /v2/list/901/task",
        {
          name: "Print flyers",
          markdown_content: "Two sides",
          tags: ["Launch"],
          due_date: Date.UTC(2026, 11, 22, 12),
          due_date_time: false,
          time_estimate: 5_400_000,
        },
      ],
      ["POST /v2/list/901/task", { name: "Pick the paper", parent: TASK }],
    ]);
    clickup.answers[`GET /v2/task/86c1new1`] = task("86c1new1");
    await attaches("86c1new1");
  },

  async update_task() {
    await ask("rename_task", { ...onTask, name: "Go" });
    await ask("set_task_status", { ...onTask, status: "done" });
    await ask("set_task_priority", { ...onTask, priority: 1 });
    await ask("set_task_assignees", { ...onTask, add: [8], remove: [7] });
    await ask("append_task_description", { ...onTask, markdown_content: "Ready" });
    await ask("add_tag", { ...onTask, tag: "Urgent" });
    await ask("remove_tag", { ...onTask, tag: "Launch" });
    await ask("add_dependency", { ...onTask, depends_on: TASK_TWO });
    await ask("link_tasks", { ...onTask, links_to: TASK_TWO });
    expect(written()).toEqual([
      [`PUT /v2/task/${TASK}`, { name: "Go" }],
      [`PUT /v2/task/${TASK}`, { status: "done" }],
      [`PUT /v2/task/${TASK}`, { priority: 1 }],
      [`PUT /v2/task/${TASK}`, { assignees: { add: [8], rem: [7] } }],
      // What was there stays, and the reader sees when the rest was added.
      [
        `PUT /v2/task/${TASK}`,
        { markdown_content: "First **draft**\n\n---\n**Edit (2026-12-18):** Ready" },
      ],
      [`POST /v2/task/${TASK}/tag/Urgent`, undefined],
      [`DELETE /v2/task/${TASK}/tag/Launch`, undefined],
      [`POST /v2/task/${TASK}/dependency`, { depends_on: TASK_TWO }],
      [`POST /v2/task/${TASK}/link/${TASK_TWO}`, undefined],
    ]);
    await attaches(TASK);
  },

  async update_task_structured() {
    clickup.answers[`PUT /v2/task/${TASK}`] = task(TASK, { date_updated: "1797700000999" });
    const { facts } = await ask("set_task_status", { ...onTask, status: "done" });
    expect(facts).toMatchObject({ ...EXACT, date_updated: "1797700000999", fields: HAS_FIELDS });
    await ask("set_task_due_date", { ...onTask, due_date: "2026-12-22" });
    await ask("set_task_due_date", { ...onTask, due_date: null });
    await ask("set_custom_field", { ...onTask, field_id: FIELD_LABELS, value: ["lab-web"] });
    await ask("clear_custom_field", { ...onTask, field_id: FIELD_LABELS });
    expect(written()).toEqual([
      [`PUT /v2/task/${TASK}`, { status: "done" }],
      // A day is kept at noon UTC, so no time zone shows the day before or after.
      [`PUT /v2/task/${TASK}`, { due_date: Date.UTC(2026, 11, 22, 12), due_date_time: false }],
      [`PUT /v2/task/${TASK}`, { due_date: null }],
      [`POST /v2/task/${TASK}/field/${FIELD_LABELS}`, { value: ["lab-web"] }],
      [`DELETE /v2/task/${TASK}/field/${FIELD_LABELS}`, undefined],
    ]);
  },

  async add_comment() {
    clickup.answers[`POST /v2/task/${TASK}/comment`] = { id: 90100055, date: 1797700000001 };
    const { facts } = await ask("comment_on_task", { ...onTask, comment_markdown: "**Done**" });
    expect(facts).toMatchObject({ id: 90100055, date: 1797700000001 });
    await ask("reply_to_comment", { ...onTask, comment_id: COMMENT_BY_KIM, comment_text: "Yes" });
    expect(written()).toEqual([
      [`POST /v2/task/${TASK}/comment`, { comment_markdown: "**Done**", notify_all: false }],
      [`POST /v2/comment/${COMMENT_BY_KIM}/reply`, { comment_text: "Yes", notify_all: false }],
    ]);
    await attaches(TASK);
  },

  async add_plain_comment() {
    await ask("comment_on_task", { ...onTask, comment_text: "**not bold**" });
    expect(written()).toEqual([
      [`POST /v2/task/${TASK}/comment`, { comment_text: "**not bold**", notify_all: false }],
    ]);
  },

  async edit_comment() {
    const { facts } = await ask("edit_comment", {
      ...onTask,
      comment_id: COMMENT,
      comment_text: "Looks great",
    });
    // The words it had, so a wrong edit can be put back.
    expect(facts).toEqual({
      comment_id: COMMENT,
      edited: true,
      date: "1797600000789",
      previous_text: "Looks good",
    });
    expect(written()).toEqual([[`PUT /v2/comment/${COMMENT}`, { comment_text: "Looks great" }]]);
  },

  async set_custom_field() {
    await ask("set_custom_field", { ...onTask, field_id: FIELD_STAGE, value: "opt-draft" });
    await ask("clear_custom_field", { ...onTask, field_id: FIELD_STAGE });
    expect(written()).toEqual([
      [`POST /v2/task/${TASK}/field/${FIELD_STAGE}`, { value: "opt-draft" }],
      [`DELETE /v2/task/${TASK}/field/${FIELD_STAGE}`, undefined],
    ]);
  },

  async move_task() {
    let moved = false;
    clickup.answers[`GET /v2/task/${TASK}`] = () =>
      moved
        ? task(TASK, {
            list: { id: LIST_TWO, name: "Press" },
            folder: { id: "72", name: "PR", hidden: false },
            status: { status: "to do" },
          })
        : task(TASK);
    clickup.answers[`PUT /v3/workspaces/42/tasks/${TASK}/home_list/${LIST_TWO}`] = () => {
      moved = true;
      return {};
    };
    const { facts } = await ask("move_task", { ...onTask, to_list_id: LIST_TWO });
    expect(facts).toMatchObject({
      confirmed: true,
      destination: { list_id: LIST_TWO, list: "Press", folder_path: ["PR"] },
      status: "to do",
    });
    // Taken and not visible yet: said so, and never sent again by itself.
    clickup.forget();
    const unseen = await ask("move_task", { ...onTask, to_list_id: LIST_TWO });
    expect(unseen.facts).toMatchObject({ sent: true, confirmed: false });
    expect(writes()).toHaveLength(1);
  },

  async archive_task() {
    await ask("archive_task", onTask);
    expect(written()).toEqual([[`PUT /v2/task/${TASK}`, { archived: true }]]);
  },

  async update_task_tag() {
    expect((await ask("add_tag", { ...onTask, tag: "LAUNCH" })).facts).toMatchObject({
      tag: "Launch",
      already_there: true,
    });
    expect((await ask("remove_tag", { ...onTask, tag: "Urgent" })).facts).toMatchObject({
      was_not_there: true,
    });
    expect(writes()).toEqual([]);
    await ask("add_tag", { ...onTask, tag: "urgent" });
    await ask("remove_tag", { ...onTask, tag: "launch" });
    expect(written()).toEqual([
      [`POST /v2/task/${TASK}/tag/Urgent`, undefined],
      [`DELETE /v2/task/${TASK}/tag/Launch`, undefined],
    ]);
  },

  async search_spaces() {
    clickup.answers["GET /v3/workspaces/42/docs"] = { docs: [{ id: DOC, name: "Handbook" }] };
    const { facts } = await ask("search_spaces", { query: "websit" });
    expect(facts).toEqual({
      spaces: [
        {
          id: "60",
          name: "Website",
          private: false,
          archived: false,
          statuses: ["to do", "in review", "done"],
          lists: [expect.objectContaining({ id: "903", name: "Ideas", task_count: "3" })],
          folders: [
            expect.objectContaining({
              id: "70",
              name: "Marketing",
              lists: [
                expect.objectContaining({ id: LIST }),
                expect.objectContaining({ id: LIST_TWO }),
              ],
            }),
          ],
          docs: [{ id: DOC, name: "Handbook" }],
        },
      ],
    });
    const all = await ask("search_spaces", { archived: true });
    expect((all.facts.spaces as { id: string }[]).map((space) => space.id)).toEqual([
      "60",
      "61",
      "69",
    ]);
    expect((await ask("get_space", { space_id: "60" })).facts).toMatchObject({ name: "Website" });
  },

  async list_workspace_lists() {
    const { facts } = await ask("list_workspace_lists", {});
    const statuses = ["to do", "in review", "done"];
    const space = { id: "60", name: "Website" };
    expect(facts).toEqual({
      lists: [
        { id: "903", name: "Ideas", space, folder_path: [], statuses },
        { id: LIST, name: "Launch", space, folder_path: ["Marketing"], statuses },
        { id: LIST_TWO, name: "Press", space, folder_path: ["Marketing"], statuses },
      ],
    });
  },

  async get_list_info() {
    const { facts } = await ask("get_list", { list_id: LIST });
    expect(facts).toMatchObject({
      id: LIST,
      name: "Launch",
      markdown_content: "For the **launch**",
      folder_path: ["Marketing"],
      space: { id: "60", name: "Website" },
      space_tags: ["Launch", "Urgent"],
    });
    expect((facts.statuses as { status: string }[]).map((one) => one.status).sort()).toEqual([
      "done",
      "in review",
      "to do",
    ]);
  },

  async get_list_fields() {
    const { facts } = await ask("list_custom_fields", { list_id: LIST });
    expect(facts).toMatchObject({
      fields: [
        {
          id: FIELD_STAGE,
          name: "Stage",
          type: "drop_down",
          type_config: { options: [{ id: "opt-draft", name: "Draft" }, { id: "opt-live" }] },
        },
        {
          id: FIELD_LABELS,
          type: "labels",
          type_config: { options: [{ id: "lab-web", label: "Web" }, { id: "lab-mail" }] },
        },
      ],
    });
  },

  async update_list_info() {
    await ask("append_list_description", { list_id: LIST, markdown_content: "Now in May" });
    expect(written()).toEqual([
      [
        "PUT /v2/list/901",
        { markdown_content: "For the **launch**\n\n---\n**Edit (2026-12-18):** Now in May" },
      ],
    ]);
  },

  async get_view() {
    const { facts } = await ask("get_view", { view_id: VIEW });
    expect(facts).toMatchObject({ view: { id: VIEW, name: "Board", type: "board" } });
  },

  async get_view_tasks() {
    const at = (seen: Seen) => Number(/page=(\d+)/.exec(seen.line)?.[1]);
    clickup.answers[`GET /v2/view/${VIEW}/task`] = (seen: Seen) => ({
      tasks: [task(`86c1view${at(seen)}`)],
      last_page: at(seen) === 2,
    });
    const { facts } = await ask("list_view_tasks", { view_id: VIEW });
    expect(facts).toMatchObject({
      tasks: [0, 1, 2].map((page) => ({
        ...EXACT,
        id: `86c1view${page}`,
        fields: HAS_FIELDS,
      })),
      field_options: { [FIELD_LABELS]: [{ id: "lab-web", label: "Web" }, { id: "lab-mail" }] },
      next_page: null,
    });
  },

  async get_time_entries() {
    const entry = {
      id: "4001",
      user: KIM,
      start: "1797500000111",
      end: "1797503600111",
      duration: "3600000",
      task_location: { list_name: "Launch", folder_name: "Marketing", space_name: "Website" },
    };
    clickup.answers["GET /v2/team/42/time_entries"] = { data: [entry] };
    const { facts } = await ask("list_time_entries", { everyone: true, task_id: TASK });
    expect(facts).toEqual({ data: [entry] });
    // Everyone's time, not only the token's own person's.
    expect(clickup.seen.at(-1)?.line).toBe(
      `GET /v2/team/42/time_entries?task_id=${TASK}&include_location_names=true&assignee=7,8`,
    );
  },

  async create_time_entry() {
    await ask("create_time_entry", {
      task_id: TASK,
      hours: 2,
      start: "2026-12-18T07:00:00+01:00",
      description: "Proofs",
    });
    expect(written()).toEqual([
      [
        "POST /v2/team/42/time_entries",
        {
          tid: TASK,
          start: Date.UTC(2026, 11, 18, 6),
          duration: 7_200_000,
          description: "Proofs",
        },
      ],
    ]);
  },

  async read_document() {
    expect((await ask("get_doc", { doc_id: DOC })).facts).toMatchObject({ name: "Handbook" });
    expect((await ask("list_doc_pages", { doc_id: DOC })).facts).toEqual([
      { id: PAGE, name: "Start", pages: [] },
    ]);
    expect((await ask("read_doc_page", { doc_id: DOC, page_id: PAGE })).facts).toMatchObject({
      content: "# Hi",
    });
    expect((await ask("read_doc_pages", { doc_id: DOC })).facts).toEqual([
      { id: PAGE, name: "Start", content: "# Hi" },
    ]);
  },

  async update_document_page() {
    const page = { doc_id: DOC, page_id: PAGE };
    await ask("update_doc_page", { ...page, content: "# New" });
    await ask("append_doc_page", { ...page, content: "More" });
    await ask("rename_doc_page", { ...page, name: "Welcome" });
    const at = `PUT /v3/workspaces/42/docs/${DOC}/pages/${PAGE}`;
    expect(written()).toEqual([
      [at, { content: "# New" }],
      [at, { content: "More", content_edit_mode: "append" }],
      [at, { name: "Welcome" }],
    ]);
  },

  async create_document_or_page() {
    clickup.answers["POST /v3/workspaces/42/docs"] = { id: DOC, name: "Guide" };
    clickup.answers[`POST /v3/workspaces/42/docs/${DOC}/pages`] = { id: PAGE, name: "Guide" };
    const made = await ask("create_doc", {
      name: "Guide",
      parent: { id: LIST, type: "LIST" },
      content: "# Start",
    });
    expect(made.facts).toMatchObject({ id: DOC, page: { id: PAGE } });
    // The Doc exists although its page does not: the caller hears its id, so none makes a second Doc.
    clickup.answers[`POST /v3/workspaces/42/docs/${DOC}/pages`] = new Reply(400, {});
    const half = await ask("create_doc", { name: "Guide", content: "# Start" });
    expect(half.facts).toMatchObject({ id: DOC, page: null });
    expect(half.facts.note).toContain("do not create the Doc again");
    clickup.answers[`POST /v3/workspaces/42/docs/${DOC}/pages`] = { id: "8cdu-123" };
    const page = await ask("create_doc_page", { doc_id: DOC, name: "Costs", content: "€ 100" });
    expect(page.facts).toMatchObject({ id: "8cdu-123" });
  },

  async read_resource() {
    expect((await ask("get_space", { space_id: "60" })).facts).toMatchObject({
      id: "60",
      members: [{ user: SAM }],
    });
    expect((await ask("search_spaces", { query: "60" })).facts).toMatchObject({
      spaces: [{ id: "60", folders: [{ id: "70" }] }],
    });
  },
};

async function attaches(taskId: string) {
  clickup.seen.length = 0;
  await ask("attach_file_to_task", {
    task_id: taskId,
    list_id: LIST,
    path: "/work/plan.pdf",
    sha256: FILE_SHA,
  });
  expect(writes()).toMatchObject([
    {
      line: `POST /v2/task/${taskId}/attachment`,
      file: {
        field: "attachment",
        name: "plan.pdf",
        type: "application/pdf",
        text: "%PDF-1.4 the plan",
      },
    },
  ]);
}

/** The separate server's own list of actions, as the plan names them. */
const SEPARATE =
  "add_comment add_plain_comment archive_task create_document_or_page create_task create_time_entry edit_comment get_list_fields get_list_info get_task_by_id get_task_structured get_time_entries get_view get_view_tasks list_workspace_lists move_task read_document read_resource search_spaces search_tasks set_custom_field update_document_page update_list_info update_task update_task_structured update_task_tag".split(
    " ",
  );

describe("the 26 actions of the separate ClickUp server", () => {
  it.each(SEPARATE)("%s has a replacement with the same facts", async (name) => {
    const replaced = REPLACED[name];
    if (!replaced) throw new Error(`nothing shows what replaces ${name}`);
    await replaced();
  });
});
