import type { ApiDialect } from "../../../forge/api";
import type { ForgeActionInput } from "./index";
import type { Meaning } from "./routes";

/**
 * What a forge's named action gives back, and what is read before a call two
 * actions share (docs/integrations.md, "GitHub").
 */

/** The facts of a variable the crew reads: its name and settings, never its value. */
const VARIABLE_FACTS = new Set([
  "name",
  "key",
  "uuid",
  "type",
  "variable_type",
  "environment_scope",
  "protected",
  "masked",
  "hidden",
  "raw",
  "secured",
  "visibility",
  "description",
  "created_at",
  "updated_at",
]);
/** What holds a list of variables, on each host. */
const VARIABLE_LISTS = new Set(["variables", "values", "total_count", "size", "page", "pagelen"]);
const VARIABLE_ACTIONS = new Set([
  "list_actions_variables",
  "set_actions_variable",
  "list_variable_names",
  "set_variable",
]);
/**
 * Fields a host answers with a secret in the open: a webhook's own secret, a
 * leaked key a secret scan found, and the key that adds a runner to a project.
 */
const SECRET_FIELDS = new Set(["secret", "runners_token"]);

// i18n-exempt: a note in an answer served to the crew
const LEFT_OUT = "Secret values and variable values were left out.";

/** The gateway's answer, or undefined for a call it could not make, which it words as plain text. */
function answerOf(text: string): { note?: string; ok?: boolean; body?: unknown } | undefined {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The gateway's answer with no variable's value and no secret in it. */
export function withoutSecrets(action: string, text: string): string {
  const answer = answerOf(text);
  if (!answer) return text;
  const removed = { any: false };
  const body =
    VARIABLE_ACTIONS.has(action) && answer.ok === true
      ? variablesIn(answer.body, removed)
      : cleaned(answer.body, false, removed);
  if (!removed.any) return text;
  const { body: _whole, note, ...rest } = answer;
  return JSON.stringify(
    { ...rest, note: note === undefined ? LEFT_OUT : `${note} ${LEFT_OUT}`, body },
    null,
    2,
  );
}

/** A variable, or a list of them, by the facts named above: a field nobody named stays out. */
function variablesIn(value: unknown, removed: { any: boolean }): unknown {
  if (Array.isArray(value)) return value.map((item) => variablesIn(item, removed));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      if (VARIABLE_LISTS.has(key)) return [[key, variablesIn(item, removed)]];
      if (VARIABLE_FACTS.has(key)) return [[key, item]];
      removed.any = true;
      return [];
    }),
  );
}

/** Any other answer without its secret fields, nor the values of the variables it carries. */
function cleaned(value: unknown, inVariables: boolean, removed: { any: boolean }): unknown {
  if (Array.isArray(value)) return value.map((item) => cleaned(item, inVariables, removed));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      const secret = SECRET_FIELDS.has(key) && typeof item === "string" && item !== "";
      if (secret || (inVariables && key === "value")) {
        removed.any = true;
        return [];
      }
      return [[key, cleaned(item, key === "variables", removed)]];
    }),
  );
}

/**
 * Whether a call sends its fields as a form, which is how Bitbucket takes a
 * commit: its JSON body would be read as nothing.
 */
export function takesForm(dialect: ApiDialect, input: ForgeActionInput): boolean {
  const path = input.path.split("?")[0] ?? "";
  if (dialect === "bitbucket")
    return input.method === "POST" && /^\/repositories\/[^/]+\/[^/]+\/src\/?$/i.test(path);
  return (
    dialect === "bitbucket-data-center" &&
    input.method === "PUT" &&
    /^\/rest\/api\/[^/]+\/(?:projects|users)\/[^/]+\/repos\/[^/]+\/browse\//i.test(path)
  );
}

/** Fields that name which pull request and version is edited, not what it says. */
const HANDLES = new Set(["id", "version"]);

/**
 * Why a call that holds two actions' fields may not go as `action`: the other
 * action's fields must say what the pull request says now, so the one that
 * was asked is all it changes.
 */
export async function changesOther(
  action: string,
  meaning: Meaning,
  input: ForgeActionInput,
  read: (path: string) => Promise<string>,
): Promise<string | undefined> {
  if ("refused" in meaning || meaning.or === undefined) return undefined;
  const other = action === meaning.action ? meaning.or : meaning.action;
  const asked = JSON.parse(input.body ?? "{}") as Record<string, unknown>;
  const answer = answerOf(await read(input.path.split("?")[0] ?? input.path));
  if (answer?.ok !== true || answer.body === null || typeof answer.body !== "object")
    // i18n-exempt: words served to the crew, which stay English
    return "The pull request could not be read first, so nothing was sent.";
  const now = answer.body as Record<string, unknown>;
  const reviewers = action === "request_reviewers";
  const moved = Object.keys(asked).filter(
    (field) =>
      !HANDLES.has(field) &&
      (field === "reviewers") !== reviewers &&
      !says(now[field], asked[field]),
  );
  return moved.length === 0
    ? undefined
    : // i18n-exempt: words served to the crew, which stay English
      `This would also change ${moved.join(", ")}, which is ${other}'s work. Send each of them as the pull request has it now, and change it with ${other}.`;
}

/** Whether `asked` says nothing the host's own `now` does not: a host answers more fields than it takes. */
function says(now: unknown, asked: unknown): boolean {
  if (Array.isArray(asked)) {
    if (!Array.isArray(now)) return asked.length === 0 && (now === undefined || now === null);
    const left = [...now];
    return (
      asked.length === now.length &&
      asked.every((item) => {
        const at = left.findIndex((each) => says(each, item));
        if (at >= 0) left.splice(at, 1);
        return at >= 0;
      })
    );
  }
  if (asked !== null && typeof asked === "object") {
    if (now === null || typeof now !== "object") return false;
    return Object.entries(asked).every(([key, value]) =>
      says((now as Record<string, unknown>)[key], value),
    );
  }
  const blank = (value: unknown) => value === undefined || value === null || value === "";
  return now === asked || (blank(now) && blank(asked));
}
