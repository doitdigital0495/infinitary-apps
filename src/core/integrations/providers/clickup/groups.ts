import * as m from "@shared/i18n/messages.generated";
import type { IntegrationActionGroup } from "@shared/integrations";

/** The groups a ClickUp row's actions sit in, in the order Settings draws them. */
const LABELS = {
  workspace: () => m.integrationsClickUpGroupWorkspace(),
  folders_lists: () => m.integrationsClickUpGroupFoldersLists(),
  read_tasks: () => m.integrationsClickUpGroupReadTasks(),
  create_tasks: () => m.integrationsClickUpGroupCreateTasks(),
  task_fields: () => m.integrationsClickUpGroupTaskFields(),
  tags_links_checklists: () => m.integrationsClickUpGroupTagsLinksChecklists(),
  comments: () => m.integrationsClickUpGroupComments(),
  time: () => m.integrationsClickUpGroupTime(),
  views_goals: () => m.integrationsClickUpGroupViewsGoals(),
  docs: () => m.integrationsClickUpGroupDocs(),
  chat: () => m.integrationsClickUpGroupChat(),
} satisfies Record<string, () => string>;

export type ClickUpGroup = keyof typeof LABELS;

export function clickupGroup(id: ClickUpGroup): IntegrationActionGroup {
  return { id, label: LABELS[id]() };
}
