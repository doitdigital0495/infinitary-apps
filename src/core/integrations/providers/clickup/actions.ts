import type { IntegrationActionSpec } from "../../binding";
import type { ClickUpAction } from "./action";
import { chatActions } from "./actions/chat";
import { commentActions } from "./actions/comments";
import { docActions } from "./actions/docs";
import { listActions } from "./actions/lists";
import { tagLinkChecklistActions } from "./actions/tagsLinksChecklists";
import { taskFieldActions } from "./actions/taskFields";
import { taskReadActions } from "./actions/taskReads";
import { taskWriteActions } from "./actions/taskWrites";
import { timeActions } from "./actions/time";
import { viewGoalActions } from "./actions/viewsGoals";
import { workspaceActions } from "./actions/workspace";
import { clickupGroup } from "./groups";

/** Every action of a ClickUp row, group by group in the order Settings draws them. */
export const CLICKUP_ACTIONS: readonly ClickUpAction[] = [
  ...workspaceActions,
  ...listActions,
  ...taskReadActions,
  ...taskWriteActions,
  ...taskFieldActions,
  ...tagLinkChecklistActions,
  ...commentActions,
  ...timeActions,
  ...viewGoalActions,
  ...docActions,
  ...chatActions,
];

/** The same as the service reads them, with their words in the person's language now. */
export function clickupActions(): IntegrationActionSpec[] {
  return CLICKUP_ACTIONS.map(({ label, group, fields: _fields, run: _run, ...spec }) => ({
    ...spec,
    label: label(),
    group: clickupGroup(group),
  }));
}
