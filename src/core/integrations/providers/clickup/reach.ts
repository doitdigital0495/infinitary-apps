import type { ClickUpCall } from "./action";
import { ClickUpRefusal } from "./action";
import { asText, type Json, record, records } from "./facts";

/** What several of ClickUp's actions look up before or beside their own request. */

/** Runs `each` over `items`, a few at a time: ClickUp allows 100 requests a minute on most plans. */
export async function fewAtATime<T, R>(
  items: readonly T[],
  each: (item: T) => Promise<R>,
  atOnce = 5,
): Promise<R[]> {
  const answers: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (let at = next++; at < items.length; at = next++) answers[at] = await each(items[at] as T);
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));
  return answers;
}

/** The answer of a read that only adds to what is already known; undefined when ClickUp refuses it. */
export async function unlessRefused<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof ClickUpRefusal) return undefined;
    throw error;
  }
}

/**
 * The task a change is about, once ClickUp says it is in the List the
 * person was asked about and in this row's workspace.
 */
export async function taskInList(
  call: ClickUpCall,
  input: { task_id: string; list_id: string },
  query?: Record<string, unknown>,
): Promise<Json> {
  let task: Json;
  try {
    task = record(await call.read(`/v2/task/${input.task_id}`, query));
  } catch (error) {
    if (error instanceof ClickUpRefusal && error.status !== undefined)
      throw new ClickUpRefusal(
        // i18n-exempt: refusal served to the model
        `ClickUp could not show task ${input.task_id} (status ${error.status}), so nothing was sent.`,
        error.status,
      );
    throw error;
  }
  if (asText(record(task.list).id) !== input.list_id)
    throw new ClickUpRefusal(
      // i18n-exempt: refusal served to the model
      `Task ${input.task_id} is not in List ${input.list_id}, so nothing was sent. Read the task to find its List.`,
    );
  // i18n-exempt: served to the model
  inWorkspace(call, task.team_id, `Task ${input.task_id}`);
  return task;
}

/** The token may reach several workspaces; a row answers for its own. */
export function inWorkspace(call: ClickUpCall, workspace: unknown, what: string): void {
  if (workspace !== undefined && workspace !== null && String(workspace) !== call.workspace)
    throw new ClickUpRefusal(
      // i18n-exempt: refusal served to the model
      `${what} is in workspace ${String(workspace)} and this row reads ${call.workspace}, so nothing was done. Use that workspace's row.`,
    );
}

/** The comments of a task, a List or a view. */
export type CommentPlace = { task_id?: string; list_id?: string; view_id?: string };
export function commentsPath(place: CommentPlace): string {
  if (place.task_id) return `/v2/task/${place.task_id}/comment`;
  if (place.view_id) return `/v2/view/${place.view_id}/comment`;
  return `/v2/list/${place.list_id}/comment`;
}

/** ClickUp answers a place's comments 25 at a time, newest first, and takes the oldest one's date and id for the page after. */
export const COMMENTS_A_PAGE = 25;
export type CommentStart = { start: string; start_id: string };
export async function commentPage(
  call: ClickUpCall,
  place: CommentPlace,
  from?: { start?: unknown; start_id?: unknown },
): Promise<{ comments: Json[]; next: CommentStart | null }> {
  const answer = record(await call.read(commentsPath(place), from));
  const comments = records(answer.comments);
  const oldest = comments.at(-1);
  return {
    comments,
    next:
      oldest && comments.length >= COMMENTS_A_PAGE
        ? { start: String(oldest.date), start_id: String(oldest.id) }
        : null,
  };
}

const COMMENT_PAGES_SEARCHED = 10;
/**
 * The comment a reply or a change is about, once ClickUp shows it among the
 * place's own comments. A reply inside a thread is not one of them, and
 * ClickUp takes no reply to a reply.
 */
export async function commentAt(
  call: ClickUpCall,
  place: CommentPlace,
  commentId: string,
): Promise<Json> {
  let from: CommentStart | null | undefined;
  for (let pages = 0; pages < COMMENT_PAGES_SEARCHED && from !== null; pages++) {
    const { comments, next } = await commentPage(call, place, from ?? undefined);
    const found = comments.find((comment) => asText(comment.id) === commentId);
    if (found) return found;
    from = next;
  }
  throw new ClickUpRefusal(
    // i18n-exempt: refusal served to the model
    `Comment ${commentId} is not among the ${COMMENT_PAGES_SEARCHED * COMMENTS_A_PAGE} newest comments there, so nothing was sent. Only a comment on the task, List or view itself can be named, not a reply inside a thread.`,
  );
}

/** The Space's tag of this name in any case, or a refusal that names the tags it has. */
export async function spaceTag(call: ClickUpCall, spaceId: string, name: string): Promise<string> {
  const tags = records(record(await call.read(`/v2/space/${spaceId}/tag`)).tags).map((tag) =>
    String(tag.name ?? ""),
  );
  const found = tags.find((tag) => sameTag(tag, name));
  if (found !== undefined) return found;
  throw new ClickUpRefusal(
    // i18n-exempt: refusal served to the model
    `Space ${spaceId} has no tag ${JSON.stringify(name)}, so nothing was sent. Its tags: ${tags.map((tag) => JSON.stringify(tag)).join(", ") || "none"}. create_space_tag makes one.`,
  );
}
export const sameTag = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A task's or List's description in Markdown, for sending it back with words
 * added. One without words answers its fields empty. Refused when ClickUp
 * shows none of its fields, and when it shows the words only as plain text:
 * sending those back would take the formatting off.
 */
export function shownMarkdown(item: Json, plain: "description" | "content", what: string): string {
  const fields = ["markdown_content", "markdown_description", plain].filter((key) => key in item);
  if (fields.length === 0)
    throw new ClickUpRefusal(
      // i18n-exempt: refusal served to the model
      `ClickUp did not show ${what}'s description, so nothing was sent.`,
    );
  const written = fields.find((key) => asText(item[key])?.trim());
  if (written === plain)
    throw new ClickUpRefusal(
      // i18n-exempt: refusal served to the model
      `ClickUp showed ${what}'s description only as plain text, so adding to it would lose its formatting. Nothing was sent. Replacing the whole description is an action of its own.`,
    );
  return (written && asText(item[written])) || "";
}

/** The heading ClickUp's appended text goes under, so a reader sees what was added and when. */
export function appended(
  before: string,
  addition: string,
  call: ClickUpCall,
  heading: boolean,
): string {
  const old = before.trimEnd();
  const day = new Date(call.now()).toISOString().slice(0, 10);
  const added = heading ? `---\n**Edit (${day}):** ${addition}` : addition;
  return old ? `${old}\n\n${added}` : added;
}
