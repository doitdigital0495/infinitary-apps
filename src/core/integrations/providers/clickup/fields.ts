import type { IntegrationScope } from "@shared/writeAsk";
import { z } from "zod";

/**
 * The input fields ClickUp's actions share, and the places their yeses cover.
 * Every `describe` and refusal here is served to the crew, which stays English.
 */

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const TEXT_MAX = 100_000;

export const id = (what: string) =>
  z
    .string()
    // i18n-exempt: refusal served to the model
    .regex(ID, "An id is letters, digits, - and _ only.")
    .describe(what);

export const userId = z.number().int().positive();
export const userIds = z.array(userId).min(1).max(100);
export const text = (what: string, max = TEXT_MAX) => z.string().min(1).max(max).describe(what);
export const anyText = (what: string, max = TEXT_MAX) => z.string().max(max).describe(what);
// i18n-exempt: served to the model
export const newName = text("The name.", 1_000);
export const priority = z
  .number()
  .int()
  .min(1)
  .max(4)
  .describe("1 urgent, 2 high, 3 normal, 4 low.");
export const settablePriority = z
  .union([priority, z.null()])
  .describe("1 urgent, 2 high, 3 normal, 4 low; null for none.");
export const flag = (what: string) => z.boolean().describe(what);
export const page = z.number().int().min(0).max(100_000).describe("The page, from 0.");
export const cursor = z
  .string()
  .min(1)
  .max(2_000)
  .describe("next_cursor of the answer before, for the next page.");
export const limit = z.number().int().min(1).max(100).describe("How many to answer, up to 100.");

/** The List of a task being changed: what the approval card names and what the call is held to. */
// i18n-exempt: served to the model
export const homeList = id(
  "The id of the List the task is in now. Checked against ClickUp before anything is sent.",
);
// i18n-exempt: served to the model
export const taskId = id("The task's id.");
// i18n-exempt: served to the model
export const customTaskIds = flag("task_id is a custom task id, such as DEV-12.");

/**
 * How much of a task the answer holds. `facts` leaves out what only a screen
 * uses, so a hundred tasks fit one answer.
 */
export const detail = z
  .enum(["facts", "full"])
  .describe(
    "facts (the default): id, name, status, List, folder_path, dates in milliseconds, people, tags, links, and each set custom field with its option ids. full: ClickUp's own answer.",
  );

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Noon UTC of a calendar day, the moment ClickUp keeps for a date with no time; none for a day no month has. */
function dayMs(value: string): number | undefined {
  const [, year, month, day] = DAY.exec(value) ?? [];
  if (!year) return undefined;
  const at = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), 12));
  return at.toISOString().slice(0, 10) === value ? at.getTime() : undefined;
}

function momentMs(
  value: string | number,
): { ms: number; day: boolean; timed: boolean } | undefined {
  if (typeof value === "number") return { ms: value, day: false, timed: false };
  if (/^\d{1,16}$/.test(value)) return { ms: Number(value), day: false, timed: false };
  const day = dayMs(value);
  if (day !== undefined) return { ms: day, day: true, timed: false };
  if (!MOMENT.test(value) || dayMs(value.slice(0, 10)) === undefined) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : { ms, day: false, timed: true };
}

// i18n-exempt: served to the model
const DATE_WORDS =
  "milliseconds since 1970, a day as YYYY-MM-DD, or a moment with its zone as 2026-12-01T09:30:00+01:00";
const written = z
  .union([z.number().int().min(0), z.string().min(1).max(40)])
  // i18n-exempt: refusal served to the model
  .refine((value) => momentMs(value) !== undefined, `Write a date as ${DATE_WORDS}.`);

/** A moment to compare with or to log time at; a bare day is its first or last millisecond where `edge` says so. */
export const moment = (what: string) => written.describe(`${what}: ${DATE_WORDS}.`);
export function msOf(value: string | number, edge: "start" | "end" = "start"): number {
  const found = momentMs(value);
  if (!found) throw new Error("the schema lets no other date through");
  if (!found.day) return found.ms;
  const midnight = found.ms - 12 * 3_600_000;
  return edge === "start" ? midnight : midnight + 24 * 3_600_000 - 1;
}

/** Why time cannot be logged from `start` to `end`; a value that is no date is left to its own field's refusal. */
export function endsLater(input: {
  start?: string | number | undefined;
  end?: string | number | undefined;
}): string | undefined {
  const [start, end] = [input.start, input.end].map((value) =>
    value !== undefined && momentMs(value) ? msOf(value) : undefined,
  );
  return start === undefined || end === undefined || end > start
    ? undefined
    : // i18n-exempt: refusal served to the model
      "The end must be after the start; a bare day is its first moment.";
}

/** A due or start date: a day alone carries no time, and null clears it. */
export const settableDate = (what: string) =>
  z
    .union([written, z.null()])
    .describe(`${what}: ${DATE_WORDS}. null clears it. A bare day is kept without a time.`);
// i18n-exempt: served to the model
export const hasTime = flag(
  "Whether the date shows its time. Worked out from the date when left out.",
);

/** ClickUp's two fields for one date, as `due_date` or `start_date`. */
export function dateFields(
  name: "due_date" | "start_date",
  value: string | number | null | undefined,
  timed: boolean | undefined,
): Record<string, unknown> {
  const flagged = (known: boolean | undefined) =>
    known === undefined ? {} : { [`${name}_time`]: known };
  if (value === undefined) return flagged(timed);
  if (value === null) return { [name]: null, ...flagged(timed) };
  const found = momentMs(value);
  if (!found) throw new Error("the schema lets no other date through");
  return {
    [name]: found.ms,
    ...flagged(timed ?? (found.day ? false : found.timed ? true : undefined)),
  };
}

export const hours = z
  .number()
  .positive()
  .max(10_000)
  .describe("The time in hours, such as 1.5, in place of milliseconds.");
export const durationMs = z.number().int().min(0).describe("The time in milliseconds.");
export const hoursMs = (value: number) => Math.round(value * 3_600_000);

/** How many of these fields the input gives. */
export function given(input: Record<string, unknown>, names: readonly string[]): string[] {
  return names.filter((name) => input[name] !== undefined);
}
export const oneOf =
  (...names: string[]) =>
  (input: Record<string, unknown>): string | undefined =>
    given(input, names).length === 1
      ? undefined
      : // i18n-exempt: refusal served to the model
        `Give exactly one of ${names.join(", ")}.`;
export const atMostOneOf =
  (...names: string[]) =>
  (input: Record<string, unknown>): string | undefined =>
    given(input, names).length <= 1
      ? undefined
      : // i18n-exempt: refusal served to the model
        `Give only one of ${names.join(", ")}.`;
export const someOf =
  (...names: string[]) =>
  (input: Record<string, unknown>): string | undefined =>
    given(input, names).length > 0
      ? undefined
      : // i18n-exempt: refusal served to the model
        `Give at least one of ${names.join(", ")}.`;

/**
 * The place one Allow covers. The key is only compared and the words are
 * read by the crew, so both stay English.
 */
const place =
  (kind: string, words: string) =>
  (at: string): IntegrationScope => ({
    key: `${kind} ${at}`,
    words: `${words} ${at}`,
  });
// i18n-exempt: served to the model
export const listPlace = place("list", "List");
export const spacePlace = place("space", "Space");
export const folderPlace = place("folder", "folder");
export const viewPlace = place("view", "view");
// i18n-exempt: served to the model
export const docPlace = place("doc", "Doc");
// i18n-exempt: served to the model
export const channelPlace = place("channel", "chat channel");
// i18n-exempt: served to the model
export const messagePlace = place("message", "chat message");
// i18n-exempt: served to the model
export const timePlace = (): IntegrationScope => ({
  key: "time",
  words: "time entries in this workspace",
});
// i18n-exempt: served to the model
export const movePlace = (from: string, to: string): IntegrationScope => ({
  key: `move ${from} to ${to}`,
  words: `moving tasks from List ${from} to List ${to}`,
});
export const inList = (input: { list_id: string }) => listPlace(input.list_id);
