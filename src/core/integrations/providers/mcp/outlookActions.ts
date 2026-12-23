import * as m from "@shared/i18n/messages.generated";
import {
  OUTLOOK_ACTION_SPECS,
  OUTLOOK_MCP_TOOLS,
  type OutlookAccess,
  type OutlookActionSpec,
  type OutlookGroup,
  outlookUnavailable,
} from "@shared/outlook";
import type { IntegrationScope } from "@shared/writeAsk";
import type { IntegrationActionSpec, IntegrationAnswer, IntegrationSplit } from "../../binding";

/**
 * The built-in Outlook connector's table (`@shared/outlook`) as an
 * integration's actions: their groups and names in the person's language,
 * the place a yes covers, and what each broader action of an earlier build
 * became (docs/integrations.md, "Outlook").
 */

/** What an Outlook row's sign-in lets its actions reach, read from its saved sign-in. */
export type OutlookRowFacts = Pick<OutlookAccess, "mailboxType" | "scopes" | "areas">;

const GROUP_LABELS: Record<OutlookGroup, () => string> = {
  read_mail: m.integrationsOutlookGroupReadMail,
  drafts: m.integrationsOutlookGroupDrafts,
  tidy_mail: m.integrationsOutlookGroupTidyMail,
  people: m.integrationsOutlookGroupPeople,
  read_calendar: m.integrationsOutlookGroupReadCalendar,
  settings_and_rules: m.integrationsOutlookGroupSettingsAndRules,
};

const LABELS: Record<string, () => string> = {
  list_mail: m.integrationsOutlookActionListMail,
  search_mail: m.integrationsOutlookActionSearchMail,
  read_mail: m.integrationsOutlookActionReadMail,
  read_thread: m.integrationsOutlookActionReadThread,
  list_folders: m.integrationsOutlookActionListFolders,
  list_drafts: m.integrationsOutlookActionListDrafts,
  list_attachments: m.integrationsOutlookActionListAttachments,
  save_attachment: m.integrationsOutlookActionSaveAttachment,
  list_categories: m.integrationsOutlookActionListCategories,
  create_draft: m.integrationsOutlookActionCreateDraft,
  reply_draft: m.integrationsOutlookActionReplyDraft,
  reply_all_draft: m.integrationsOutlookActionReplyAllDraft,
  forward_draft: m.integrationsOutlookActionForwardDraft,
  update_draft: m.integrationsOutlookActionUpdateDraft,
  discard_draft: m.integrationsOutlookActionDiscardDraft,
  move_mail: m.integrationsOutlookActionMoveMail,
  archive_mail: m.integrationsOutlookActionArchiveMail,
  mark_read: m.integrationsOutlookActionMarkRead,
  mark_unread: m.integrationsOutlookActionMarkUnread,
  flag_mail: m.integrationsOutlookActionFlagMail,
  clear_flag: m.integrationsOutlookActionClearFlag,
  complete_flag: m.integrationsOutlookActionCompleteFlag,
  categorize_mail: m.integrationsOutlookActionCategorizeMail,
  clear_categories: m.integrationsOutlookActionClearCategories,
  create_folder: m.integrationsOutlookActionCreateFolder,
  rename_folder: m.integrationsOutlookActionRenameFolder,
  delete_mail: m.integrationsOutlookActionDeleteMail,
  read_profile: m.integrationsOutlookActionReadProfile,
  search_contacts: m.integrationsOutlookActionSearchContacts,
  read_contact: m.integrationsOutlookActionReadContact,
  search_people: m.integrationsOutlookActionSearchPeople,
  search_directory: m.integrationsOutlookActionSearchDirectory,
  list_calendars: m.integrationsOutlookActionListCalendars,
  list_events: m.integrationsOutlookActionListEvents,
  read_event: m.integrationsOutlookActionReadEvent,
  find_free_time: m.integrationsOutlookActionFindFreeTime,
  read_auto_reply: m.integrationsOutlookActionReadAutoReply,
  read_working_hours: m.integrationsOutlookActionReadWorkingHours,
  read_language_and_time_zone: m.integrationsOutlookActionReadLanguageAndTimeZone,
  list_rules: m.integrationsOutlookActionListRules,
  set_auto_reply: m.integrationsOutlookActionSetAutoReply,
  turn_off_auto_reply: m.integrationsOutlookActionTurnOffAutoReply,
  create_rule: m.integrationsOutlookActionCreateRule,
  update_rule: m.integrationsOutlookActionUpdateRule,
  delete_rule: m.integrationsOutlookActionDeleteRule,
};

/**
 * An Outlook action's place is its mailbox, so Allow for this task and Always
 * allow here cover one mailbox: the signed-in one, or a shared one by address.
 * A move adds its destination folder.
 */
function outlookScope(spec: OutlookActionSpec) {
  return (input: unknown): IntegrationScope => {
    const fields = (input ?? {}) as Record<string, unknown>;
    const mailbox =
      typeof fields.mailbox === "string" && fields.mailbox.trim() !== ""
        ? fields.mailbox.trim().toLowerCase()
        : undefined;
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    const into =
      spec.name === "move_mail" && typeof fields.destination === "string"
        ? ` to folder ${fields.destination}`
        : "";
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    return {
      key: `mailbox ${mailbox ?? "own"}${into}`,
      words: `${spec.title.toLowerCase()}${into} in ${mailbox ? `the shared mailbox ${mailbox}` : "the signed-in Outlook mailbox"}`,
    };
  };
}

const SCHEMAS = new Map(OUTLOOK_MCP_TOOLS.map((tool) => [tool.name, tool.inputSchema]));

/**
 * Outlook's actions come from the connector's own table, not the tool list
 * the row saved, so a row made before an action existed lists it too, marked
 * unavailable until its sign-in grants the permission.
 */
export function outlookActions(row: OutlookRowFacts): IntegrationActionSpec[] {
  return OUTLOOK_ACTION_SPECS.map((spec) => {
    const unavailable = outlookUnavailable(spec, row);
    return {
      name: spec.name,
      tool: spec.name,
      mcpTool: spec.name,
      label: LABELS[spec.name]?.() ?? spec.title,
      group: { id: spec.group, label: GROUP_LABELS[spec.group]() },
      effect: spec.effect,
      description: spec.description,
      ...(spec.earlier ? { earlier: spec.earlier } : {}),
      input: spec.input,
      schema: SCHEMAS.get(spec.name) as Record<string, unknown>,
      ...(spec.delivers ? { delivers: spec.delivers } : {}),
      ...(spec.mailbox ? { scope: outlookScope(spec) } : {}),
      ...(spec.noLasting ? { noLasting: true as const } : {}),
      ...(spec.startsOff ? { startsOff: true as const } : {}),
      ...(unavailable ? { unavailable } : {}),
    };
  });
}

type Fields = Record<string, unknown>;

/**
 * An action whose earlier build also did what a new one does now. `turn`
 * answers the new action's name and input for an input that asks for that,
 * or this action's own input without the field that told them apart; an
 * input it does not know is left for the schema to refuse.
 */
function narrowed(
  name: string,
  covers: readonly string[],
  turn: (input: Fields) => { action?: string; input: Fields },
): IntegrationSplit {
  const spec = OUTLOOK_ACTION_SPECS.find((entry) => entry.name === name) as OutlookActionSpec;
  return {
    name,
    keeps: true,
    was: { descriptions: [spec.earlier ?? spec.description], effect: spec.effect },
    covers,
    resolve: (input) => {
      if (!input || typeof input !== "object" || Array.isArray(input))
        return { action: name, input };
      const turned = turn(input as Fields);
      return { action: turned.action ?? name, input: turned.input };
    },
  };
}

function without(input: Fields, field: string): Fields {
  const { [field]: _dropped, ...rest } = input;
  return rest;
}

const FLAG_ACTIONS: ReadonlyMap<unknown, string> = new Map([
  ["flagged", "flag_mail"],
  ["complete", "complete_flag"],
  ["notFlagged", "clear_flag"],
]);

/** The 25 actions of the builds before the 45: 24 kept their names, six of them doing less. */
export const OUTLOOK_SPLITS: readonly IntegrationSplit[] = [
  {
    name: "read_mailbox_settings",
    was: {
      // i18n-exempt: an earlier build's served words, matched against kept yeses
      descriptions: [
        "Read the mailbox's automatic reply state, time zone, language and working hours.",
      ],
      effect: "reads",
    },
    covers: ["read_auto_reply", "read_working_hours", "read_language_and_time_zone"],
    // Its input never said which part, so the answer names the two actions that read the rest.
    resolve: (input) => ({ action: "read_auto_reply", input }),
  },
  narrowed("list_mail", ["search_mail", "list_drafts"], (input) => {
    if (input.search === undefined) return { input };
    const { search, ...rest } = input;
    const searched = { folder: "inbox", ...rest, query: search };
    return { action: "search_mail", input: rest.skip === 0 ? without(searched, "skip") : searched };
  }),
  narrowed("reply_draft", ["reply_all_draft"], (input) =>
    typeof input.reply_all === "boolean"
      ? {
          ...(input.reply_all ? { action: "reply_all_draft" } : {}),
          input: without(input, "reply_all"),
        }
      : { input },
  ),
  narrowed("mark_read", ["mark_unread"], (input) =>
    typeof input.is_read === "boolean"
      ? { ...(input.is_read ? {} : { action: "mark_unread" }), input: without(input, "is_read") }
      : { input },
  ),
  narrowed("flag_mail", ["clear_flag", "complete_flag"], (input) => {
    const action = FLAG_ACTIONS.get(input.status);
    return action ? { action, input: without(input, "status") } : { input };
  }),
  narrowed("categorize_mail", ["clear_categories"], (input) =>
    Array.isArray(input.categories) && input.categories.length === 0
      ? { action: "clear_categories", input: without(input, "categories") }
      : { input },
  ),
  narrowed("set_auto_reply", ["turn_off_auto_reply"], (input) =>
    input.status === "disabled"
      ? { action: "turn_off_auto_reply", input: without(input, "status") }
      : { input },
  ),
];

/** A delivering action's answer from the child, whose text carries the file (`save_attachment`). */
export function outlookFile(answer: IntegrationAnswer): IntegrationAnswer {
  if (answer.refused) return answer;
  const { name, type, content } = JSON.parse(answer.text) as Record<string, string>;
  return {
    text: "",
    file: {
      name: name || "attachment",
      ...(type ? { type } : {}),
      bytes: Buffer.from(content ?? "", "base64"),
    },
  };
}
