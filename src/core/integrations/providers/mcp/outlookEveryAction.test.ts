import { OUTLOOK_AREAS, OUTLOOK_TOOLS, outlookSpecOf } from "@shared/outlook";
import { afterEach, describe, expect, it } from "vitest";
import {
  outlookAccessFor,
  outlookGraphWorld,
  SHARED_MAILBOX,
} from "../../../../../tests/helpers/outlookGraphWorld";
import {
  AGENDA_PDF,
  type OutlookStandIn,
  type StandInMailbox,
} from "../../../../../tests/helpers/outlookStandIn";
import { OutlookGraphError, OutlookInvalidInputError } from "./outlookGraph";

/**
 * Source: the approved plan of INA-426, "stand-in tests per action" and
 * "Shared mailboxes use the same actions with the mailbox named". Each
 * action's row names the one Microsoft request that does its work and what
 * the person's mailbox holds, or what the crew reads, once it ran.
 */

const standIns: OutlookStandIn[] = [];
afterEach(async () => {
  while (standIns.length > 0) await standIns.pop()?.close();
});

async function world(...access: Parameters<typeof outlookGraphWorld>) {
  const made = await outlookGraphWorld(...access);
  standIns.push(made.standIn);
  return made;
}

const MESSAGE = "AAMkInboxMsg001=";
const DRAFT = "AAMkDraftMsg001=";
const RULE = "AQMkRuleOne=";
const PROJECTS = "AAMkFolderprojects=";
const message = (box: StandInMailbox, id = MESSAGE) => box.messages.find((m) => m.id === id);
const folderOf = (box: StandInMailbox, subject: string) =>
  box.messages.find((m) => m.subject === subject)?.folder;
const newest = (box: StandInMailbox) => box.messages[0];
const addresses = (list: { emailAddress: { address: string } }[] | undefined) =>
  (list ?? []).map((entry) => entry.emailAddress.address);

type Row = {
  input?: Record<string, unknown>;
  /** The last request the action makes, under the mailbox's own prefix unless it starts with `/`. */
  sends: string;
  answers?: Record<string, unknown>;
  /** Puts the mailbox where the action has something to change. */
  starts?: (box: StandInMailbox) => void;
  /** What the mailbox holds after a change. */
  leaves?: (box: StandInMailbox) => unknown;
  value?: unknown;
};

const ROWS: Record<string, Row> = {
  list_mail: {
    input: { folder: "sentitems" },
    sends: "GET mailFolders/sentitems/messages",
    answers: { count: 1, messages: [{ subject: "Re: Architecture review" }] },
  },
  search_mail: {
    input: { query: "budget" },
    sends: "GET messages",
    answers: { count: 1, messages: [{ id: MESSAGE, subject: "Q4 Project Sync" }] },
  },
  read_mail: {
    input: { message_id: MESSAGE },
    sends: "GET messages/AAMkInboxMsg001%3D",
    answers: { subject: "Q4 Project Sync", body: expect.stringContaining("Q4 timeline & review") },
  },
  read_thread: {
    input: { conversation_id: "AAQkAGConversation001=" },
    sends: "GET messages",
    answers: { count: 1, more: false, messages: [{ id: MESSAGE, truncated: false }] },
  },
  list_folders: {
    input: { parent_folder: "inbox" },
    sends: "GET mailFolders/inbox/childFolders",
    answers: { count: 1, folders: [{ id: PROJECTS, name: "Projects" }] },
  },
  list_drafts: {
    sends: "GET mailFolders/drafts/messages",
    answers: { count: 1, messages: [{ id: DRAFT, isDraft: true }] },
  },
  list_attachments: {
    input: { message_id: MESSAGE },
    sends: "GET messages/AAMkInboxMsg001%3D/attachments",
    answers: {
      count: 3,
      more: false,
      attachments: [
        { name: "Agenda.pdf", type: "application/pdf", kind: "file" },
        { name: "Budget thread", kind: "item" },
        { name: "Q4 plan.xlsx", kind: "link" },
      ],
    },
  },
  save_attachment: {
    input: { message_id: MESSAGE, attachment_id: "AAMkAttachAgenda001=" },
    sends: "GET messages/AAMkInboxMsg001%3D/attachments/AAMkAttachAgenda001%3D/$value",
    answers: {
      name: "Agenda.pdf",
      type: "application/pdf",
      content: AGENDA_PDF.toString("base64"),
    },
  },
  list_categories: {
    sends: "GET /me/outlook/masterCategories",
    answers: {
      count: 2,
      categories: [
        { name: "Finance", color: "preset4" },
        { name: "Travel", color: "preset7" },
      ],
    },
  },
  create_draft: {
    input: { subject: "Offer", body: "Attached soon.", to: ["riley@fabrikam.example"] },
    sends: "POST messages",
    answers: { subject: "Offer", isDraft: true },
    leaves: (box) => [
      newest(box)?.folder,
      newest(box)?.body.content,
      addresses(newest(box)?.toRecipients),
    ],
    value: ["drafts", "Attached soon.", ["riley@fabrikam.example"]],
  },
  reply_draft: {
    input: { message_id: MESSAGE, comment: "Works for me." },
    sends: "POST messages/AAMkInboxMsg001%3D/createReply",
    answers: { subject: "RE: Q4 Project Sync", isDraft: true },
    leaves: (box) => [newest(box)?.folder, addresses(newest(box)?.toRecipients)],
    value: ["drafts", ["sam@contoso.example"]],
  },
  reply_all_draft: {
    input: { message_id: MESSAGE, comment: "Works for me." },
    sends: "POST messages/AAMkInboxMsg001%3D/createReplyAll",
    answers: { subject: "RE: Q4 Project Sync", isDraft: true },
    leaves: (box) => addresses(newest(box)?.toRecipients).includes("taylor@contoso.example"),
    value: true,
  },
  forward_draft: {
    input: { message_id: MESSAGE, to: ["jordan@contoso.example"] },
    sends: "POST messages/AAMkInboxMsg001%3D/createForward",
    answers: { subject: "FW: Q4 Project Sync", isDraft: true },
    leaves: (box) => [newest(box)?.folder, addresses(newest(box)?.toRecipients)],
    value: ["drafts", ["jordan@contoso.example"]],
  },
  update_draft: {
    input: { message_id: DRAFT, subject: "Final notes" },
    sends: "PATCH messages/AAMkDraftMsg001%3D",
    answers: { subject: "Final notes" },
    leaves: (box) => [message(box, DRAFT)?.subject, message(box, DRAFT)?.body.content],
    value: ["Final notes", "Notes in progress."],
  },
  discard_draft: {
    input: { message_id: DRAFT },
    sends: "POST messages/AAMkDraftMsg001%3D/move",
    answers: { deleted: true, folder: "deleteditems" },
    leaves: (box) => folderOf(box, "Existing Draft"),
    value: "deleteditems",
  },
  move_mail: {
    input: { message_id: MESSAGE, destination: PROJECTS },
    sends: "POST messages/AAMkInboxMsg001%3D/move",
    answers: { moved: true, destination: PROJECTS },
    leaves: (box) => folderOf(box, "Q4 Project Sync"),
    value: "projects",
  },
  archive_mail: {
    input: { message_id: MESSAGE },
    sends: "POST messages/AAMkInboxMsg001%3D/move",
    answers: { moved: true, destination: "archive" },
    leaves: (box) => folderOf(box, "Q4 Project Sync"),
    value: "archive",
  },
  mark_read: {
    input: { message_id: MESSAGE },
    sends: "PATCH messages/AAMkInboxMsg001%3D",
    answers: { isRead: true },
    leaves: (box) => message(box)?.isRead,
    value: true,
  },
  mark_unread: {
    input: { message_id: "AAMkSentMsg001=" },
    sends: "PATCH messages/AAMkSentMsg001%3D",
    answers: { isRead: false },
    leaves: (box) => message(box, "AAMkSentMsg001=")?.isRead,
    value: false,
  },
  flag_mail: {
    input: { message_id: MESSAGE },
    sends: "PATCH messages/AAMkInboxMsg001%3D",
    answers: { flag: "flagged" },
    leaves: (box) => message(box)?.flag,
    value: { flagStatus: "flagged" },
  },
  clear_flag: {
    input: { message_id: MESSAGE },
    sends: "PATCH messages/AAMkInboxMsg001%3D",
    answers: { flag: "notFlagged" },
    leaves: (box) => message(box)?.flag,
    value: { flagStatus: "notFlagged" },
  },
  complete_flag: {
    input: { message_id: MESSAGE },
    sends: "PATCH messages/AAMkInboxMsg001%3D",
    answers: { flag: "complete" },
    leaves: (box) => message(box)?.flag,
    value: { flagStatus: "complete" },
  },
  categorize_mail: {
    input: { message_id: MESSAGE, categories: ["Finance"] },
    sends: "PATCH messages/AAMkInboxMsg001%3D",
    answers: { categories: ["Finance"] },
    leaves: (box) => message(box)?.categories,
    value: ["Finance"],
  },
  clear_categories: {
    input: { message_id: MESSAGE },
    sends: "PATCH messages/AAMkInboxMsg001%3D",
    answers: { categories: [] },
    leaves: (box) => message(box)?.categories,
    value: [],
  },
  create_folder: {
    input: { name: "Offers", parent_folder: "inbox" },
    sends: "POST mailFolders/AAMkFolderinbox%3D/childFolders",
    answers: { name: "Offers" },
    leaves: (box) => box.folders.find((folder) => folder.name === "Offers")?.parentKey,
    value: "inbox",
  },
  rename_folder: {
    input: { folder: PROJECTS, name: "Clients" },
    sends: "PATCH mailFolders/AAMkFolderprojects%3D",
    answers: { id: PROJECTS, name: "Clients" },
    leaves: (box) => box.folders.find((folder) => folder.id === PROJECTS)?.name,
    value: "Clients",
  },
  delete_mail: {
    input: { message_id: MESSAGE },
    sends: "POST messages/AAMkInboxMsg001%3D/move",
    answers: { deleted: true, folder: "deleteditems" },
    leaves: (box) => folderOf(box, "Q4 Project Sync"),
    value: "deleteditems",
  },
  read_profile: {
    sends: "GET /me",
    answers: { name: "Alex Doe", address: "alex@contoso.example", jobTitle: "Engineer" },
  },
  search_contacts: {
    input: { query: "ri" },
    sends: "GET contacts",
    answers: { count: 1, contacts: [{ id: "c2", name: "Riley Chen" }] },
  },
  read_contact: {
    input: { contact_id: "c1" },
    sends: "GET contacts/c1",
    answers: {
      name: "Sam Lee",
      emails: ["sam@contoso.example"],
      businessAddress: "Stationsplein 1, Utrecht, 3511 ED",
      notes: "Prefers a call before noon.",
    },
  },
  search_people: {
    input: { query: "jordan" },
    sends: "GET /me/people",
    answers: { count: 1, people: [{ name: "Jordan Fox", emails: ["jordan@contoso.example"] }] },
  },
  search_directory: {
    input: { query: "taylor" },
    sends: "GET /users",
    answers: { count: 1, users: [{ name: "Taylor Kim", address: "taylor@contoso.example" }] },
  },
  list_calendars: {
    sends: "GET calendars",
    answers: {
      count: 2,
      calendars: [
        { id: "AAMkCalendarOwn=", name: "Calendar", isDefault: true },
        { id: "AAMkCalendarTravel=", name: "Travel", isDefault: false },
      ],
    },
  },
  list_events: {
    input: { start: "2026-12-21", end: "2026-12-22", calendar_id: "AAMkCalendarTravel=" },
    sends: "GET calendars/AAMkCalendarTravel%3D/calendarView",
    answers: { count: 1, events: [{ id: "e2", subject: "Train to Utrecht", showAs: "oof" }] },
  },
  read_event: {
    input: { event_id: "e1" },
    sends: "GET events/e1",
    answers: {
      subject: "Budget review",
      location: "Room 4",
      body: "Bring the Q4 numbers.",
      answer: "tentativelyAccepted",
      attendees: [
        { person: "Jordan Fox <jordan@contoso.example>", type: "required", answer: "accepted" },
      ],
      meetingLink: "https://teams.example/l/meetup-join/budget",
    },
  },
  find_free_time: {
    input: { start: "2026-12-21", end: "2026-12-22", people: ["sam@contoso.example"] },
    sends: "POST calendar/getSchedule",
    answers: { schedules: [{ person: "sam@contoso.example", busy: [{ status: "busy" }] }] },
  },
  read_auto_reply: {
    sends: "GET /me/mailboxSettings",
    answers: { automaticReplies: { status: "disabled", externalAudience: "all" } },
  },
  read_working_hours: {
    sends: "GET /me/mailboxSettings",
    answers: {
      workingHours: { daysOfWeek: ["monday", "tuesday"], startTime: "08:00:00" },
    },
  },
  read_language_and_time_zone: {
    sends: "GET /me/mailboxSettings",
    answers: { language: "en-US", timeZone: "W. Europe Standard Time" },
  },
  list_rules: {
    sends: "GET mailFolders/inbox/messageRules",
    answers: { count: 1, rules: [{ id: RULE, name: "Newsletters", enabled: true }] },
  },
  set_auto_reply: {
    input: { status: "alwaysEnabled", internal_message: "Back on Monday." },
    sends: "PATCH mailboxSettings",
    answers: { status: "alwaysEnabled" },
    leaves: (box) => box.mailboxSettings.automaticRepliesSetting,
    value: {
      status: "alwaysEnabled",
      externalAudience: "all",
      internalReplyMessage: "Back on Monday.",
      externalReplyMessage: "",
    },
  },
  turn_off_auto_reply: {
    starts: (box) =>
      Object.assign(box.mailboxSettings.automaticRepliesSetting as object, {
        status: "alwaysEnabled",
      }),
    sends: "PATCH mailboxSettings",
    answers: { status: "disabled" },
    leaves: (box) =>
      (box.mailboxSettings.automaticRepliesSetting as Record<string, unknown>).status,
    value: "disabled",
  },
  create_rule: {
    input: { display_name: "Invoices", subject_contains: ["invoice"], move_to_folder: PROJECTS },
    sends: "POST mailFolders/inbox/messageRules",
    answers: { name: "Invoices" },
    leaves: (box) => box.rules.at(-1)?.actions,
    value: { moveToFolder: PROJECTS },
  },
  update_rule: {
    input: { rule_id: RULE, enabled: false },
    sends: "PATCH mailFolders/inbox/messageRules/AQMkRuleOne%3D",
    answers: { name: "Newsletters", enabled: false },
    leaves: (box) => box.rules[0]?.isEnabled,
    value: false,
  },
  delete_rule: {
    input: { rule_id: RULE },
    sends: "DELETE mailFolders/inbox/messageRules/AQMkRuleOne%3D",
    answers: { deleted: true },
    leaves: (box) => box.rules.length,
    value: 0,
  },
};

const newsletters = () => ({
  id: RULE,
  displayName: "Newsletters",
  sequence: 1,
  isEnabled: true,
  conditions: { subjectContains: ["newsletter"], bodyContains: ["unsubscribe"] },
  actions: { markAsRead: true, moveToFolder: PROJECTS },
});

/** The mailbox as a string, so an action on one mailbox can be shown to have left another alone. */
const whole = (box: StandInMailbox) => JSON.stringify(box);

describe("every Outlook action does its own Microsoft request", () => {
  it("has a row here for each action the connector offers", () => {
    expect(Object.keys(ROWS)).toEqual(OUTLOOK_TOOLS);
  });

  it.each(Object.entries(ROWS))("%s in the signed-in mailbox", async (op, row) => {
    const { standIn, run } = await world();
    standIn.mailbox.rules.push(newsletters());
    if (row.starts) row.starts(standIn.mailbox);
    const before = structuredClone(row.leaves?.(standIn.mailbox));
    const answer = await run(op, row.input ?? {});
    const last = standIn.graphRequests.at(-1);
    const path = last?.url.replace("/v1.0/", "").split("?")[0];
    const [method, route] = row.sends.split(" ") as [string, string];
    expect(`${last?.method} ${path}`).toBe(
      `${method} ${route.startsWith("/") ? route.slice(1) : `me/${route}`}`,
    );
    expect(answer).toMatchObject(row.answers ?? {});
    if (row.leaves) {
      expect(before, "the mailbox already held what the action leaves").not.toEqual(row.value);
      expect(row.leaves(standIn.mailbox)).toEqual(row.value);
    }
    expect(standIn.forbiddenGraphRequests).toEqual([]);
  });

  const shared = Object.entries(ROWS).filter(([op]) => outlookSpecOf(op)?.mailbox);
  it.each(shared)("%s in a shared mailbox, when it is named", async (op, row) => {
    const { standIn, run } = await world();
    const own = whole(standIn.mailbox);
    const before = structuredClone(row.leaves?.(standIn.shared));
    const answer = await run(op, { ...row.input, mailbox: SHARED_MAILBOX });
    const [method, route] = row.sends.split(" ") as [string, string];
    const last = standIn.graphRequests.at(-1);
    expect(`${last?.method} ${last?.url.split("?")[0]}`).toBe(
      `${method} /v1.0/users/team%40contoso.example/${route}`,
    );
    expect(answer).toMatchObject(row.answers ?? {});
    if (row.leaves) {
      expect(before, "the mailbox already held what the action leaves").not.toEqual(row.value);
      expect(row.leaves(standIn.shared)).toEqual(row.value);
    }
    expect(whole(standIn.mailbox)).toBe(own);
  });

  it("offers the mailbox to mail, contact and calendar actions, and to none that act on the account", () => {
    expect(OUTLOOK_TOOLS.filter((name) => !outlookSpecOf(name)?.mailbox)).toEqual([
      "list_categories",
      "read_profile",
      "search_people",
      "search_directory",
      "read_auto_reply",
      "read_working_hours",
      "read_language_and_time_zone",
      "list_rules",
      "set_auto_reply",
      "turn_off_auto_reply",
      "create_rule",
      "update_rule",
      "delete_rule",
    ]);
  });
});

describe("what the new Outlook actions refuse", () => {
  it("saves no attached item or link, and no file past 25 MB, and says how the person gets it", async () => {
    const { standIn, run } = await world();
    const attachments = message(standIn.mailbox)?.attachments ?? [];
    const file = attachments[0];
    if (!file) throw new Error("the stand-in message has no attachment");
    attachments.push({
      ...file,
      id: "AAMkAttachVideo001=",
      name: "Tour.mp4",
      size: 25 * 1024 * 1024 + 1,
    });
    for (const [attachment_id, words] of [
      ["AAMkAttachMail001=", /an Outlook item, not a file.*opens it in Outlook/],
      ["AAMkAttachLink001=", /a link, not a file/],
      ["AAMkAttachVideo001=", /is 26 MB, past the 25 MB/],
      ["AAMkAttachGone=", /was not found/],
    ] as const)
      await expect(
        run("save_attachment", { message_id: MESSAGE, attachment_id }),
        attachment_id,
      ).rejects.toThrow(words);
    expect(standIn.graphRequests.some((request) => request.url.includes("$value"))).toBe(false);
  });

  it("stops reading a file that is larger than Microsoft said it was", async () => {
    const { standIn, run } = await world();
    const file = message(standIn.mailbox)?.attachments?.[0];
    if (!file) throw new Error("the stand-in message has no attachment");
    file.bytes = Buffer.alloc(25 * 1024 * 1024 + 1);
    await expect(
      run("save_attachment", { message_id: MESSAGE, attachment_id: file.id }),
    ).rejects.toThrow(/larger than allowed/);
  });

  it("reads a conversation newest first across folders, with a long text cut and marked so", async () => {
    const { standIn, run } = await world();
    const first = message(standIn.mailbox);
    if (!first) throw new Error("the stand-in has no inbox message");
    const answered = {
      ...first,
      id: "AAMkSentMsg002=",
      folder: "sentitems",
      subject: "RE: Q4 Project Sync",
      receivedDateTime: "2026-12-16T11:00:00Z",
      body: { contentType: "text" as const, content: "z".repeat(4_001) },
    };
    standIn.mailbox.messages.push(answered);
    const thread = await run("read_thread", { conversation_id: "AAQkAGConversation001=" });
    const messages = thread.messages as { id: string; body: string; truncated: boolean }[];
    expect(messages.map(({ id, truncated }) => [id, truncated])).toEqual([
      ["AAMkSentMsg002=", true],
      [MESSAGE, false],
    ]);
    expect(messages[0]?.body.length).toBeLessThanOrEqual(4_000);
    const page = await run("read_thread", {
      conversation_id: "AAQkAGConversation001=",
      limit: 1,
    });
    expect(page).toMatchObject({ count: 1, more: true, messages: [{ id: "AAMkSentMsg002=" }] });
  });

  it("discards only a draft, never another message", async () => {
    const { standIn, run } = await world();
    const before = whole(standIn.mailbox);
    await expect(run("discard_draft", { message_id: MESSAGE })).rejects.toThrow(
      /Only a saved draft can be discarded/,
    );
    expect(whole(standIn.mailbox)).toBe(before);
  });

  it("renames none of Outlook's own folders, by name or by id, nor one in Deleted Items", async () => {
    const { standIn, run } = await world();
    const before = whole(standIn.mailbox);
    for (const folder of [
      "inbox",
      "AAMkFolderinbox=",
      "AAMkFoldersentitems=",
      "AAMkFolderjunkemail=",
      "AAMkFoldertrashold=",
      "AAMkFolderrecoverableitemspurges=",
    ])
      await expect(run("rename_folder", { folder, name: "Mine" }), folder).rejects.toBeInstanceOf(
        OutlookGraphError,
      );
    expect(whole(standIn.mailbox)).toBe(before);
  });
});

describe("update_rule changes one rule and keeps the rest of it", () => {
  async function withRule(change: Partial<ReturnType<typeof newsletters>> & object = {}) {
    const made = await world();
    const rule = { ...newsletters(), ...change };
    made.standIn.mailbox.rules.push(rule);
    return { ...made, rule };
  }

  it("keeps every condition and action not named, and removes one given as an empty list", async () => {
    const { run, rule } = await withRule();
    await run("update_rule", { rule_id: RULE, mark_importance: "low", body_contains: [] });
    expect(rule).toMatchObject({
      displayName: "Newsletters",
      isEnabled: true,
      conditions: { subjectContains: ["newsletter"], bodyContains: [] },
      actions: { markAsRead: true, moveToFolder: PROJECTS, markImportance: "low" },
    });
  });

  it("refuses to change a rule that forwards or deletes, or that Outlook keeps read-only", async () => {
    for (const change of [
      { actions: { markAsRead: true, forwardTo: [{ emailAddress: { address: "x@y.example" } }] } },
      { actions: { delete: true } },
      { isReadOnly: true },
      { actions: { moveToFolder: "AAMkFoldertrashold=" } },
    ]) {
      const { standIn, run } = await withRule(change as never);
      const before = whole(standIn.mailbox);
      await expect(
        run("update_rule", { rule_id: RULE, enabled: true }),
        JSON.stringify(change),
      ).rejects.toBeInstanceOf(OutlookGraphError);
      expect(whole(standIn.mailbox)).toBe(before);
    }
  });

  it("does not take a forward or delete Microsoft returned as unset for one that acts", async () => {
    const { run, rule } = await withRule({
      actions: { markAsRead: true, delete: false, forwardTo: [], redirectTo: null } as never,
    });
    await run("update_rule", { rule_id: RULE, display_name: "Letters" });
    expect(rule).toMatchObject({ displayName: "Letters", actions: { markAsRead: true } });
  });

  it("refuses a change that would leave the rule matching everything or doing nothing", async () => {
    const { standIn, run } = await withRule({
      conditions: { subjectContains: ["newsletter"], bodyContains: [] },
      actions: { assignCategories: ["News"] } as never,
    });
    const before = whole(standIn.mailbox);
    for (const change of [{ subject_contains: [] }, { assign_categories: [] }, {}])
      await expect(run("update_rule", { rule_id: RULE, ...change })).rejects.toBeInstanceOf(
        OutlookInvalidInputError,
      );
    expect(whole(standIn.mailbox)).toBe(before);
  });

  // Microsoft answers a yes-or-no part nobody set as false.
  it("counts a part that is false as neither a condition nor an action", async () => {
    const { standIn, run } = await withRule({
      conditions: { subjectContains: ["newsletter"], isMeetingRequest: false } as never,
      actions: { markAsRead: true, stopProcessingRules: false } as never,
    });
    const before = whole(standIn.mailbox);
    for (const change of [{ subject_contains: [] }, { mark_as_read: false }])
      await expect(
        run("update_rule", { rule_id: RULE, ...change }),
        JSON.stringify(change),
      ).rejects.toBeInstanceOf(OutlookInvalidInputError);
    await expect(
      run("create_rule", { display_name: "Idle", subject_contains: ["x"], mark_as_read: false }),
    ).rejects.toBeInstanceOf(OutlookInvalidInputError);
    expect(whole(standIn.mailbox)).toBe(before);
  });

  it("sends a false it was given, so a rule can stop marking mail read", async () => {
    const { run, rule } = await withRule();
    await run("update_rule", { rule_id: RULE, mark_as_read: false });
    expect(rule.actions).toEqual({ markAsRead: false, moveToFolder: PROJECTS });
  });
});

/**
 * Source: INA-426, "The 17 actions of the two older Outlook rows have a
 * tested replacement". Those rows went through an ordinary MCP server; each
 * entry is the Microsoft request that tool made and the action here that
 * makes the same one, so a person can remove the older rows.
 */
describe("the two older Outlook rows' 17 actions each have a replacement", () => {
  const box = { mailbox: SHARED_MAILBOX };
  const REPLACED: [row: string, old: string, asked: string, by: [string, object][]][] = [
    ["read and draft", "list_mail_folders", "GET me/mailFolders", [["list_folders", {}]]],
    [
      "read and draft",
      "list_mail_messages",
      "GET me/messages",
      [["search_mail", { query: "budget" }]],
    ],
    [
      "read and draft",
      "create_draft_email",
      "POST me/messages",
      [["create_draft", { subject: "Hi", body: "Hello" }]],
    ],
    [
      "read and draft",
      "get_mail_message",
      "GET me/messages/AAMkInboxMsg001%3D",
      [["read_mail", { message_id: MESSAGE }]],
    ],
    [
      "read and draft",
      "move_mail_message",
      "POST me/messages/AAMkInboxMsg001%3D/move",
      [
        ["move_mail", { message_id: MESSAGE, destination: PROJECTS }],
        ["archive_mail", { message_id: MESSAGE }],
      ],
    ],
    [
      "read and draft",
      "list_shared_mailbox_folders",
      "GET users/team/mailFolders",
      [["list_folders", box]],
    ],
    [
      "read and draft",
      "list_shared_mailbox_messages",
      "GET users/team/messages",
      [["search_mail", { query: "budget", ...box }]],
    ],
    [
      "read and draft",
      "move_shared_mailbox_message",
      "POST users/team/messages/AAMkInboxMsg001%3D/move",
      [["move_mail", { message_id: MESSAGE, destination: PROJECTS, ...box }]],
    ],
    [
      "operations mail",
      "list_shared_mailbox_folders",
      "GET users/team/mailFolders",
      [["list_folders", box]],
    ],
    [
      "operations mail",
      "create_shared_mailbox_folder",
      "POST users/team/mailFolders",
      [["create_folder", { name: "Offers", ...box }]],
    ],
    [
      "operations mail",
      "list_shared_mailbox_child_folders",
      "GET users/team/mailFolders/AAMkFolderinbox%3D/childFolders",
      [["list_folders", { parent_folder: "AAMkFolderinbox=", ...box }]],
    ],
    [
      "operations mail",
      "create_shared_mailbox_child_folder",
      "POST users/team/mailFolders/AAMkFolderinbox%3D/childFolders",
      [["create_folder", { name: "Offers", parent_folder: "AAMkFolderinbox=", ...box }]],
    ],
    [
      "operations mail",
      "list_shared_mailbox_folder_messages",
      "GET users/team/mailFolders/AAMkFolderprojects%3D/messages",
      [["list_mail", { folder: PROJECTS, ...box }]],
    ],
    [
      "operations mail",
      "list_shared_mailbox_messages",
      "GET users/team/messages",
      [["search_mail", { query: "budget", ...box }]],
    ],
    [
      "operations mail",
      "get_shared_mailbox_message",
      "GET users/team/messages/AAMkInboxMsg001%3D",
      [["read_mail", { message_id: MESSAGE, ...box }]],
    ],
    [
      "operations mail",
      "update_shared_mailbox_message",
      "PATCH users/team/messages/AAMkInboxMsg001%3D",
      [
        ["mark_read", { message_id: MESSAGE, ...box }],
        ["mark_unread", { message_id: MESSAGE, ...box }],
        ["flag_mail", { message_id: MESSAGE, ...box }],
        ["clear_flag", { message_id: MESSAGE, ...box }],
        ["complete_flag", { message_id: MESSAGE, ...box }],
        ["categorize_mail", { message_id: MESSAGE, categories: ["Finance"], ...box }],
        ["clear_categories", { message_id: MESSAGE, ...box }],
      ],
    ],
    [
      "operations mail",
      "move_shared_mailbox_message",
      "POST users/team/messages/AAMkInboxMsg001%3D/move",
      [["move_mail", { message_id: MESSAGE, destination: PROJECTS, ...box }]],
    ],
  ];

  it.each(REPLACED)("%s: %s", async (_row, _old, asked, replacements) => {
    for (const [op, input] of replacements) {
      const { standIn, run } = await world(
        outlookAccessFor(OUTLOOK_AREAS, "work", [SHARED_MAILBOX]),
      );
      await run(op, input);
      const last = standIn.graphRequests.at(-1);
      const path = last?.url
        .replace("/v1.0/", "")
        .replace("team%40contoso.example", "team")
        .split("?")[0];
      expect(`${last?.method} ${path}`, op).toBe(asked);
    }
  });
});
