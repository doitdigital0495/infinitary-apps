import * as m from "@shared/i18n/messages.generated";
import { actionsOf, type ClickUpAction, plainRead } from "../action";
import { fieldOptions, type Json, record, records, taskFacts } from "../facts";
import { atMostOneOf, detail, flag, id, page } from "../fields";
import { inWorkspace } from "../reach";

const action = actionsOf("views_goals");
const reads = { effect: "reads" } as const;
// i18n-exempt: served to the model
const viewId = id("The view's id.");
/** ClickUp answers a view 30 tasks at a time. */
const VIEW_PAGES = 20;

// i18n-exempt: served to the model
export const viewGoalActions: readonly ClickUpAction[] = [
  action({
    ...reads,
    name: "list_views",
    label: m.integrationsClickUpListViews,
    description:
      "The views of a List, folder or Space, or with no id those of the whole workspace.",
    fields: {
      list_id: id("The List's id.").optional(),
      folder_id: id("The folder's id.").optional(),
      space_id: id("The Space's id.").optional(),
    },
    check: atMostOneOf("list_id", "folder_id", "space_id"),
    run: (input, call) => {
      if (input.list_id !== undefined) return call.read(`/v2/list/${input.list_id}/view`);
      if (input.folder_id !== undefined) return call.read(`/v2/folder/${input.folder_id}/view`);
      if (input.space_id !== undefined) return call.read(`/v2/space/${input.space_id}/view`);
      return call.read(`/v2/team/${call.workspace}/view`);
    },
  }),
  action({
    ...reads,
    name: "get_view",
    label: m.integrationsClickUpGetView,
    description: "One view: its name, type, where it sits, and its filters, sorting and columns.",
    fields: { view_id: viewId },
    run: plainRead("/v2/view/{view_id}"),
  }),
  action({
    ...reads,
    name: "list_view_tasks",
    label: m.integrationsClickUpListViewTasks,
    description: `The tasks a view shows, with its own filters. Reads every page, up to ${VIEW_PAGES}; next_page says where to go on when there is more. Give page for one page.`,
    fields: { view_id: viewId, page: page.optional(), detail: detail.optional() },
    run: async (input, call) => {
      const path = `/v2/view/${input.view_id}/task`;
      if (input.detail === "full") return call.read(path, { page: input.page ?? 0 });
      const first = input.page ?? 0;
      const most = input.page === undefined ? VIEW_PAGES : 1;
      const found: Json[] = [];
      let at = first;
      let more = true;
      for (; more && at < first + most; at++) {
        const answer = record(await call.read(path, { page: at }));
        const tasks = records(answer.tasks);
        found.push(...tasks);
        // A view that never says which page is its last ends at the first empty one.
        more = answer.last_page !== true && tasks.length > 0;
      }
      return {
        tasks: found.map((task) => taskFacts(task)),
        field_options: fieldOptions(found),
        next_page: more ? at : null,
      };
    },
  }),
  action({
    ...reads,
    name: "list_goals",
    label: m.integrationsClickUpListGoals,
    description: "The workspace's goals with their progress and targets.",
    fields: { include_completed: flag("Also answer the goals that are done.").optional() },
    run: plainRead("/v2/team/{workspace}/goal"),
  }),
  action({
    ...reads,
    name: "get_goal",
    label: m.integrationsClickUpGetGoal,
    description: "One goal with its targets, people and progress.",
    fields: { goal_id: id("The goal's id.") },
    run: async (input, call) => {
      const answer = await call.read(`/v2/goal/${input.goal_id}`);
      // i18n-exempt: refusal served to the model
      inWorkspace(call, record(record(answer).goal).team_id, `Goal ${input.goal_id}`);
      return answer;
    },
  }),
];
