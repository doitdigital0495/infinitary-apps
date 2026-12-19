import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import type { IntegrationActionSpec } from "../../binding";
import { WHOLE_ACTION } from "../../scopes";
import { CLICKUP_ROUTES, type ClickUpEffect, type ClickUpMatch, matchClickUpRoute } from "./routes";

/**
 * The three actions of a ClickUp row (docs/integrations.md, "ClickUp"): `read`,
 * `change` and `comment`. Each takes a route from `CLICKUP_ROUTES` and the
 * effect it declares is the route list's own, never read off the method.
 */

const BODY_MAX = 100_000;

const queryValue = z.union([
  z.string().max(2_000),
  z.number(),
  z.boolean(),
  z.array(z.string().max(500)).max(50),
]);

const pathField = z
  .string()
  .min(1)
  .max(300)
  .describe("The path after /api, without a query: /v2/list/901/task.");
const queryField = z
  .record(z.string().min(1).max(100), queryValue)
  .optional()
  .describe(
    'Query parameters; an array repeats the key, as ClickUp\'s "statuses[]" does. Numbers and booleans are sent as text.',
  );
const bodyField = z.record(z.string(), z.json()).describe("The JSON body ClickUp's route takes.");
const listField = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/)
  .describe(
    "The id of the List the task is in (for a move, the List it is leaving). Required on a task route, and checked against ClickUp before anything is sent.",
  );

function checkRoute(
  effect: ClickUpEffect,
  method: string,
  input: { path: string; body?: unknown; list_id?: string },
  issue: (message: string) => void,
): ClickUpMatch | undefined {
  const match = matchClickUpRoute(method, input.path);
  if (!match || match.route.effect !== effect) {
    // i18n-exempt: refusal served to the model
    issue(
      `${method} ${input.path} is not a ClickUp route this action reaches. show lists the routes it takes.`,
    );
    return undefined;
  }
  if (input.body !== undefined && JSON.stringify(input.body).length > BODY_MAX)
    // i18n-exempt: refusal served to the model
    issue(`The body is longer than ${BODY_MAX} characters.`);
  if ((match.route.place === "task" || match.route.place === "move") && !input.list_id)
    // i18n-exempt: refusal served to the model
    issue("A route on a task needs list_id, the List the task is in.");
  return match;
}

export const clickupReadInputSchema = z
  .strictObject({ path: pathField, query: queryField })
  .superRefine((input, ctx) => {
    checkRoute("reads", "GET", input, (message) => ctx.addIssue({ code: "custom", message }));
  });

export const clickupChangeInputSchema = z
  .strictObject({
    method: z.enum(["POST", "PUT", "DELETE"]),
    path: pathField,
    query: queryField,
    body: bodyField.optional(),
    list_id: listField.optional(),
  })
  .superRefine((input, ctx) => {
    checkRoute("changes", input.method, input, (message) =>
      ctx.addIssue({ code: "custom", message }),
    );
  });

export const clickupCommentInputSchema = z
  .strictObject({
    path: pathField,
    body: bodyField,
    list_id: listField.optional(),
  })
  .superRefine((input, ctx) => {
    checkRoute("sends", "POST", input, (message) => ctx.addIssue({ code: "custom", message }));
  });

function routeLines(effect: ClickUpEffect): string {
  return CLICKUP_ROUTES.filter((route) => route.effect === effect)
    .map((route) => `${route.method} ${route.template}`)
    .join("; ");
}

/** What Allow for this task covers: the List a change or comment lands in, or its Doc, time entries, chat channel or chat message. */
export function clickupScope(input: unknown): { key: string; words: string } {
  const {
    method = "GET",
    path,
    list_id,
  } = input as {
    method?: string;
    path: string;
    list_id?: string;
  };
  const match = matchClickUpRoute(method, path);
  if (!match) return WHOLE_ACTION;
  const { place } = match.route;
  const { params } = match;
  // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
  if (place === "list") return { key: `list ${params.list}`, words: `List ${params.list}` };
  // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
  if (place === "task") return { key: `list ${list_id}`, words: `List ${list_id}` };
  if (place === "move")
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    return {
      key: `move ${list_id} to ${params.target}`,
      words: `moving tasks from List ${list_id} to List ${params.target}`,
    };
  if (place === "time")
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    return {
      key: `time ${params.team}`,
      words: `time entries in workspace ${params.team}`,
    };
  if (place === "doc")
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    return { key: `doc ${params.doc}`, words: `Doc ${params.doc}` };
  if (place === "message")
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    return { key: `message ${params.message}`, words: `replies to chat message ${params.message}` };
  // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
  return { key: `channel ${params.channel}`, words: `chat channel ${params.channel}` };
}

export function clickupActions(): IntegrationActionSpec[] {
  return [
    {
      name: "read",
      label: m.integrationsClickUpActionRead(),
      effect: "reads",
      // i18n-exempt: model-facing action description stays English
      description: `Read ClickUp with a GET: tasks, views and their tasks, Lists, folders, Spaces, custom fields, comments, time entries, Docs, chat, members. Give path (after /api) and optional query. ClickUp ids are in the path; this row's workspace id is in its about line. Routes: ${routeLines("reads")}. A rate limit (429) is waited out up to twice.`,
      input: clickupReadInputSchema,
    },
    {
      name: "change",
      label: m.integrationsClickUpActionChange(),
      effect: "changes",
      // i18n-exempt: model-facing action description stays English
      description: `Change ClickUp: create and update a task (archive with {"archived": true}), set or clear a custom field, add or remove a tag, move a task, update a List, add or edit time entries and Doc pages. Give method, path, body and, on a task route, list_id. Nothing deletes a task, List, comment or Doc. Routes: ${routeLines("changes")}. A rate limit is never retried; call again.`,
      input: clickupChangeInputSchema,
      scope: clickupScope,
    },
    {
      name: "comment",
      label: m.integrationsClickUpActionComment(),
      effect: "sends",
      // i18n-exempt: model-facing action description stays English
      description: `Post a comment on a task or List, or a chat message, as the person; it can notify people. Give path, body ({"comment_text": "..."} for a comment, {"content": "...", "type": "message"} for chat) and, on a task route, list_id. Routes: ${routeLines("sends")}. A rate limit is never retried; call again.`,
      input: clickupCommentInputSchema,
      scope: clickupScope,
    },
  ];
}
