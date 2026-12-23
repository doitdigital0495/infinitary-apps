import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import {
  actionsOf,
  besides,
  type ClickUpAction,
  type ClickUpCall,
  ClickUpRefusal,
} from "../action";
import { asText, commentFacts, type Json, record, records } from "../facts";
import {
  detail,
  flag,
  homeList,
  id,
  listPlace,
  oneOf,
  taskId,
  text,
  userId,
  viewPlace,
} from "../fields";
import {
  type CommentPlace,
  type CommentStart,
  commentAt,
  commentPage,
  commentsPath,
  fewAtATime,
  taskInList,
  unlessRefused,
} from "../reach";

const action = actionsOf("comments");
const reads = { effect: "reads" } as const;
const sends = { effect: "sends" } as const;
// i18n-exempt: served to the model
const viewId = id("The view's id.");
// i18n-exempt: served to the model
const commentId = id("The comment's id. A reply inside a thread cannot be named here.");

// i18n-exempt: served to the model
const paging = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(250)
    .describe("How many comments, 25 unless you ask for more.")
    .optional(),
  start: z
    .union([z.string().regex(/^\d{1,20}$/), z.number().int()])
    .describe("next.start of the answer before, for older comments.")
    .optional(),
  start_id: id("next.start_id of the answer before.").optional(),
  include_replies: flag("false leaves out the replies under each comment.").optional(),
  detail: z
    .enum(["facts", "full"])
    .describe("full answers one page as ClickUp does, without replies.")
    .optional(),
} as const;
type Paging = {
  limit?: number | undefined;
  start?: string | number | undefined;
  start_id?: string | undefined;
  include_replies?: boolean | undefined;
  detail?: "facts" | "full" | undefined;
};
const pagingCheck = (input: Paging) =>
  (input.start === undefined) !== (input.start_id === undefined)
    ? // i18n-exempt: refusal served to the model
      "Give start and start_id together."
    : undefined;

const repliesOf = async (call: ClickUpCall, comment: string): Promise<Json[]> =>
  records(record(await call.read(`/v2/comment/${comment}/reply`)).comments).map(commentFacts);

/** A place's comments, newest first, each with the replies under it, and where the older ones start. */
async function listComments(call: ClickUpCall, place: CommentPlace, input: Paging) {
  const from =
    input.start !== undefined ? { start: input.start, start_id: input.start_id } : undefined;
  if (input.detail === "full") return call.read(commentsPath(place), from);
  const most = input.limit ?? 25;
  const found: Json[] = [];
  let next: CommentStart | null = null;
  let at: { start?: unknown; start_id?: unknown } | undefined = from;
  do {
    const page = await commentPage(call, place, at);
    found.push(...page.comments);
    next = page.next;
    at = next ?? undefined;
  } while (next && found.length < most);
  const kept = found.slice(0, most);
  const last = kept.at(-1);
  const comments = await fewAtATime(kept, async (comment) => {
    const facts = commentFacts(comment);
    if (input.include_replies === false || !Number(comment.reply_count ?? 0)) return facts;
    // A thread that cannot be read leaves its count, so the reader sees there is more.
    const replies = await unlessRefused(repliesOf(call, String(comment.id)));
    return { ...facts, replies: replies ?? null };
  });
  return {
    comments,
    next:
      last && (next || kept.length < found.length)
        ? { start: String(last.date), start_id: String(last.id) }
        : null,
  };
}

// i18n-exempt: served to the model
const said = {
  comment_text: text("The words, as plain text.").optional(),
  comment_markdown: text("The words in Markdown.").optional(),
  comment: z
    .array(z.record(z.string(), z.json()))
    .min(1)
    .max(1_000)
    .describe(
      'ClickUp\'s own blocks, for a mention: [{"text": "Hi "}, {"type": "tag", "user": {"id": 183}}].',
    )
    .optional(),
} as const;
const saidOnce = oneOf("comment_text", "comment_markdown", "comment");
// i18n-exempt: served to the model
const notify = flag(
  "true also notifies the person posting. The people assigned and watching always hear of it.",
);
const posting = {
  ...said,
  assignee: userId.describe("The id of a person to assign it to.").optional(),
  group_assignee: z.string().min(1).max(100).optional(),
  notify_all: notify.optional(),
} as const;
const body = (input: Json, not: readonly string[]): Json => ({
  ...besides(input, not),
  notify_all: input.notify_all === true,
});

/** Where a comment is, so the approval names a place and the call is held to it. */
// i18n-exempt: served to the model
const at = {
  comment_id: commentId,
  task_id: id("The task the comment is on; give its list_id as well.").optional(),
  list_id: id("The List the comment is on, or the List of task_id.").optional(),
  view_id: id("The view the comment is on.").optional(),
} as const;
const AT = Object.keys(at);
type At = {
  comment_id: string;
  task_id?: string | undefined;
  list_id?: string | undefined;
  view_id?: string | undefined;
};
const placed = (input: At): string | undefined => {
  if (input.view_id !== undefined ? input.task_id || input.list_id : !input.list_id)
    // i18n-exempt: refusal served to the model
    return "Say where the comment is: task_id with list_id, list_id alone for a comment on the List itself, or view_id.";
  return undefined;
};
const atPlace = (input: At) =>
  input.view_id !== undefined ? viewPlace(input.view_id) : listPlace(String(input.list_id));

/** The comment itself, once it is found where the input says it is. */
async function commentThere(call: ClickUpCall, input: At): Promise<Json> {
  if (input.view_id !== undefined)
    return commentAt(call, { view_id: input.view_id }, input.comment_id);
  if (input.task_id === undefined)
    return commentAt(call, { list_id: String(input.list_id) }, input.comment_id);
  const task = await taskInList(call, { task_id: input.task_id, list_id: String(input.list_id) });
  return commentAt(call, { task_id: String(task.id) }, input.comment_id);
}

// i18n-exempt: served to the model
export const commentActions: readonly ClickUpAction[] = [
  action({
    ...reads,
    name: "list_task_comments",
    label: m.integrationsClickUpListTaskComments,
    description:
      "The comments on a task, newest first, each with its replies, files and exact time in milliseconds.",
    fields: { task_id: taskId, ...paging },
    check: pagingCheck,
    run: (input, call) => listComments(call, { task_id: input.task_id }, input),
  }),
  action({
    ...reads,
    name: "list_list_comments",
    label: m.integrationsClickUpListListComments,
    description: "The comments on a List itself, newest first, each with its replies.",
    fields: { list_id: id("The List's id."), ...paging },
    check: pagingCheck,
    run: (input, call) => listComments(call, { list_id: input.list_id }, input),
  }),
  action({
    ...reads,
    name: "list_view_comments",
    label: m.integrationsClickUpListViewComments,
    description: "The comments on a view, newest first, each with its replies.",
    fields: { view_id: viewId, ...paging },
    check: pagingCheck,
    run: (input, call) => listComments(call, { view_id: input.view_id }, input),
  }),
  action({
    ...reads,
    name: "list_comment_replies",
    label: m.integrationsClickUpListCommentReplies,
    description: "The replies under one comment.",
    fields: { comment_id: commentId, detail: detail.optional() },
    run: async (input, call) =>
      input.detail === "full"
        ? call.read(`/v2/comment/${input.comment_id}/reply`)
        : { comments: await repliesOf(call, input.comment_id) },
  }),
  action({
    ...sends,
    name: "comment_on_task",
    label: m.integrationsClickUpCommentOnTask,
    description:
      "Post a comment on a task as the person the token belongs to. Give comment_text, comment_markdown or comment.",
    fields: { task_id: taskId, list_id: homeList, ...posting },
    check: saidOnce,
    scope: (input) => listPlace(input.list_id),
    run: async (input, call) => {
      const task = await taskInList(call, input);
      return call.write("POST", `/v2/task/${String(task.id)}/comment`, {
        body: body(input, ["task_id", "list_id"]),
      });
    },
  }),
  action({
    ...sends,
    name: "reply_to_comment",
    label: m.integrationsClickUpReplyToComment,
    description:
      "Reply in the thread under a comment, once it is found where you say it is. Threads are one level deep.",
    fields: { ...at, ...posting },
    check: (input) => placed(input) ?? saidOnce(input),
    scope: atPlace,
    run: async (input, call) => {
      await commentThere(call, input);
      return call.write("POST", `/v2/comment/${input.comment_id}/reply`, {
        body: body(input, AT),
      });
    },
  }),
  action({
    ...sends,
    name: "comment_on_list",
    label: m.integrationsClickUpCommentOnList,
    description: "Post a comment on a List itself, as the person the token belongs to.",
    fields: { list_id: id("The List's id."), ...posting },
    check: saidOnce,
    scope: (input) => listPlace(input.list_id),
    run: (input, call) =>
      call.write("POST", `/v2/list/${input.list_id}/comment`, { body: body(input, ["list_id"]) }),
  }),
  action({
    ...sends,
    name: "comment_on_view",
    label: m.integrationsClickUpCommentOnView,
    description: "Post a comment on a view, as the person the token belongs to.",
    fields: { view_id: viewId, ...said, notify_all: notify.optional() },
    check: saidOnce,
    scope: (input) => viewPlace(input.view_id),
    run: (input, call) =>
      call.write("POST", `/v2/view/${input.view_id}/comment`, { body: body(input, ["view_id"]) }),
  }),
  action({
    ...sends,
    name: "assign_comment",
    label: m.integrationsClickUpAssignComment,
    description: "Assign a comment to a person, who is told of it. Its words stay.",
    fields: { ...at, assignee: userId.describe("The person's user id.") },
    check: placed,
    scope: atPlace,
    run: async (input, call) => {
      await commentThere(call, input);
      await call.write("PUT", `/v2/comment/${input.comment_id}`, {
        body: { assignee: input.assignee },
      });
      return { comment_id: input.comment_id, assignee: input.assignee };
    },
  }),
  action({
    effect: "changes",
    name: "edit_comment",
    label: m.integrationsClickUpEditComment,
    description:
      "Replace the whole text of a comment the token's own person wrote; anyone else's is refused. The answer holds the words it had. ClickUp shows no sign of an edit and keeps the comment's date.",
    fields: { ...at, ...said },
    check: (input) => placed(input) ?? saidOnce(input),
    scope: atPlace,
    run: async (input, call) => {
      const before = await commentThere(call, input);
      if (asText(record(before.user).id) !== call.user)
        throw new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          `Comment ${input.comment_id} was written by someone else, so it is not edited. reply_to_comment answers it.`,
        );
      await call.write("PUT", `/v2/comment/${input.comment_id}`, { body: besides(input, AT) });
      return {
        comment_id: input.comment_id,
        edited: true,
        date: asText(before.date),
        previous_text: before.comment_text ?? "",
      };
    },
  }),
  action({
    effect: "changes",
    name: "resolve_comment",
    label: m.integrationsClickUpResolveComment,
    description: "Mark a comment as resolved, or as open again with resolved: false.",
    fields: { ...at, resolved: flag("true unless you say false.").optional() },
    check: placed,
    scope: atPlace,
    run: async (input, call) => {
      await commentThere(call, input);
      const resolved = input.resolved !== false;
      await call.write("PUT", `/v2/comment/${input.comment_id}`, { body: { resolved } });
      return { comment_id: input.comment_id, resolved };
    },
  }),
];
