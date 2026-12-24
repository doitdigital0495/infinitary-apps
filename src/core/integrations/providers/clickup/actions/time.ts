import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import { actionsOf, besides, type ClickUpAction, type ClickUpCall, plainRead } from "../action";
import { type Json, record, records } from "../facts";
import {
  anyText,
  atMostOneOf,
  customTaskIds,
  durationMs,
  endsLater,
  flag,
  given,
  hours,
  hoursMs,
  id,
  moment,
  msOf,
  oneOf,
  someOf,
  timePlace,
  userId,
} from "../fields";

const action = actionsOf("time");
const reads = { effect: "reads" } as const;
const shared = { effect: "changes", scope: timePlace } as const;
// i18n-exempt: served to the model
const entryId = id("The time entry's id.");
// i18n-exempt: served to the model
const tid = id("The task the time is for.");
// i18n-exempt: served to the model
const billable = flag("Whether the time is billable.");
const tags = z
  .array(
    z.strictObject({
      name: z.string().min(1).max(200),
      tag_fg: z.string().max(20).optional(),
      tag_bg: z.string().max(20).optional(),
    }),
  )
  .max(50)
  .describe('Time entry tags, such as [{"name": "travel"}].');
// i18n-exempt: served to the model
const included = {
  include_task_tags: flag("Also answer the task's tags.").optional(),
  include_location_names: flag(
    "Also answer the List's, folder's and Space's names; true unless you say false.",
  ).optional(),
  include_approval_history: flag("Also answer the approval's history.").optional(),
  include_approval_details: flag("Also answer the approval.").optional(),
} as const;

/** ClickUp answers only the token's own person's time unless each person is named. */
async function everyone(call: ClickUpCall): Promise<string> {
  const teams = records(record(await call.read("/v2/team")).teams);
  const own = teams.find((team) => String(team.id) === call.workspace);
  return records(own?.members)
    .map((member) => record(member.user).id)
    .filter((one) => one !== undefined && one !== null)
    .join(",");
}

// i18n-exempt: served to the model
const lengthFields = {
  start: moment("When it started").optional(),
  end: moment("When it ended").optional(),
  duration: durationMs.optional(),
  hours: hours.optional(),
} as const;
type Length = {
  start?: string | number | undefined;
  end?: string | number | undefined;
  duration?: number | undefined;
  hours?: number | undefined;
};
const length = (input: Length): Json => ({
  ...(input.start !== undefined ? { start: msOf(input.start) } : {}),
  ...(input.end !== undefined ? { end: msOf(input.end) } : {}),
  ...(input.duration !== undefined ? { duration: input.duration } : {}),
  ...(input.hours !== undefined ? { duration: hoursMs(input.hours) } : {}),
});
const LENGTH = Object.keys(lengthFields);

// i18n-exempt: served to the model
export const timeActions: readonly ClickUpAction[] = [
  action({
    ...reads,
    name: "list_time_entries",
    label: m.integrationsClickUpListTimeEntries,
    description:
      "Time entries with their task, person, start, end and duration in milliseconds; a negative duration is a timer still running. Without dates, the last 30 days. Answers the token's own person unless assignee names others or everyone is true, which ClickUp allows owners and admins.",
    fields: {
      start_date: moment("From").optional(),
      end_date: moment("Until").optional(),
      assignee: z
        .union([
          userId,
          z.string().regex(/^\d{1,20}(,\d{1,20})*$/),
          z.array(userId).min(1).max(100),
        ])
        .describe("Whose time, by user id.")
        .optional(),
      everyone: flag("The time of every person in the workspace.").optional(),
      space_id: id("Only time on this Space's tasks.").optional(),
      folder_id: id("Only time on this folder's tasks.").optional(),
      list_id: id("Only time on this List's tasks.").optional(),
      task_id: id("Only time on this task.").optional(),
      custom_task_ids: customTaskIds.optional(),
      is_billable: billable.optional(),
      ...included,
    },
    check: (input) =>
      atMostOneOf("space_id", "folder_id", "list_id", "task_id")(input) ??
      atMostOneOf("assignee", "everyone")(input),
    run: async (input, call) => {
      const people = input.everyone
        ? await everyone(call)
        : Array.isArray(input.assignee)
          ? input.assignee.join(",")
          : input.assignee;
      return call.read(`/v2/team/${call.workspace}/time_entries`, {
        ...besides(input, ["start_date", "end_date", "assignee", "everyone"]),
        include_location_names: input.include_location_names !== false,
        ...(input.start_date !== undefined ? { start_date: msOf(input.start_date) } : {}),
        ...(input.end_date !== undefined ? { end_date: msOf(input.end_date, "end") } : {}),
        ...(people !== undefined ? { assignee: people } : {}),
        ...(input.custom_task_ids ? { team_id: call.workspace } : {}),
      });
    },
  }),
  action({
    ...reads,
    name: "get_time_entry",
    label: m.integrationsClickUpGetTimeEntry,
    description: "One time entry.",
    fields: { entry_id: entryId, ...included },
    run: plainRead("/v2/team/{workspace}/time_entries/{entry_id}"),
  }),
  action({
    ...reads,
    name: "get_running_timer",
    label: m.integrationsClickUpGetRunningTimer,
    description:
      "The timer running now for the token's own person, or for assignee; none when it is off.",
    fields: { assignee: userId.describe("Whose timer, by user id.").optional() },
    run: plainRead("/v2/team/{workspace}/time_entries/current"),
  }),
  action({
    ...shared,
    name: "create_time_entry",
    label: m.integrationsClickUpCreateTimeEntry,
    description:
      "Log time that was worked: when it started, and how long in hours or milliseconds, or when it ended.",
    fields: {
      task_id: tid.optional(),
      ...lengthFields,
      start: moment("When it started"),
      description: anyText("What was done.").optional(),
      billable: billable.optional(),
      assignee: userId
        .describe("Whose time; ClickUp lets owners and admins name others.")
        .optional(),
      tags: tags.optional(),
    },
    // ClickUp reads a negative duration as a timer still running.
    check: (input) => oneOf("end", "duration", "hours")(input) ?? endsLater(input),
    run: (input, call) => {
      const long = length(input);
      return call.write("POST", `/v2/team/${call.workspace}/time_entries`, {
        body: {
          ...besides(input, ["task_id", ...LENGTH]),
          ...long,
          // ClickUp asks for a duration beside an end too, and works from the end.
          duration: long.duration ?? Number(long.end) - Number(long.start),
          ...(input.task_id !== undefined ? { tid: input.task_id } : {}),
        },
      });
    },
  }),
  action({
    ...shared,
    name: "update_time_entry",
    label: m.integrationsClickUpUpdateTimeEntry,
    description:
      "Change a time entry: its words, task, tags, times or whether it is billable. start and end go together.",
    fields: {
      entry_id: entryId,
      task_id: tid.optional(),
      ...lengthFields,
      description: anyText("What was done.").optional(),
      billable: billable.optional(),
      tags: tags.optional(),
      tag_action: z.enum(["replace", "add", "remove"]).optional(),
    },
    check: (input) =>
      someOf("task_id", ...LENGTH, "description", "billable", "tags")(input) ??
      atMostOneOf("duration", "hours")(input) ??
      (given(input, ["start", "end"]).length === 1
        ? "Give start and end together."
        : endsLater(input)),
    run: (input, call) =>
      call.write("PUT", `/v2/team/${call.workspace}/time_entries/${input.entry_id}`, {
        body: {
          ...besides(input, ["entry_id", "task_id", ...LENGTH]),
          ...length(input),
          ...(input.task_id !== undefined ? { tid: input.task_id } : {}),
        },
      }),
  }),
  action({
    ...shared,
    name: "start_timer",
    label: m.integrationsClickUpStartTimer,
    description: "Start a timer for the token's own person; it runs until stop_timer.",
    fields: {
      task_id: tid.optional(),
      description: anyText("What is being done.").optional(),
      billable: billable.optional(),
      tags: tags.optional(),
    },
    run: (input, call) =>
      call.write("POST", `/v2/team/${call.workspace}/time_entries/start`, {
        body: {
          ...besides(input, ["task_id"]),
          ...(input.task_id !== undefined ? { tid: input.task_id } : {}),
        },
      }),
  }),
  action({
    ...shared,
    name: "stop_timer",
    label: m.integrationsClickUpStopTimer,
    description: "Stop the timer running for the token's own person, which logs its time.",
    fields: {},
    run: (_input, call) => call.write("POST", `/v2/team/${call.workspace}/time_entries/stop`),
  }),
  action({
    ...shared,
    name: "delete_time_entry",
    label: m.integrationsClickUpDeleteTimeEntry,
    description: "Delete a time entry. ClickUp keeps no copy.",
    startsOff: true,
    fields: { entry_id: entryId },
    run: (input, call) =>
      call.write("DELETE", `/v2/team/${call.workspace}/time_entries/${input.entry_id}`),
  }),
];
