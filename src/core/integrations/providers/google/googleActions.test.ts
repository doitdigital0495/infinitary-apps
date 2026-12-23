import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { integrationGroupChosen } from "@shared/integrations";
import { afterEach, describe, expect, it } from "vitest";
import { STUDIO_CALENDAR } from "../../../../../tests/helpers/calendarStandIn";
import {
  call,
  lastCall,
  ran,
  ranOnceTurnedOn,
  sentAfterCard,
  signedInGoogle,
} from "../../../../../tests/helpers/googleActionCalls";
import { STAND_IN_ACCOUNT } from "../../../../../tests/helpers/googleStandIn";
import type { GoogleWorld } from "../../../../../tests/helpers/googleWorld";

/**
 * INA-426's approved plan, from the captain's ask that every connection
 * offer far more, far finer actions: built-in Google offers 67 named
 * actions in six groups, the 22 it had keep their names, rules and kept
 * choices, Google asks about reads and changes itself, sends, invitations,
 * replies and sharing ask the captain, and trash, delete and clear start
 * off. This file holds the list, the rules, and Gmail's and Calendar's new
 * actions; `googleFileActions.test.ts` holds Drive's, Docs' and Sheets'.
 *
 * Google is the stand-in (`tests/helpers/googleStandIn.ts`), whose tools
 * take only the fields Google's own lists publish.
 */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});
const signedIn = () => signedInGoogle(cleanup);

const googleRow = (world: GoogleWorld) => {
  const row = world.integrations.view().integrations.find((entry) => entry.id === "google");
  if (!row) throw new Error("Google is not signed in.");
  return row;
};
const rulesOf = (world: GoogleWorld) =>
  Object.fromEntries(googleRow(world).actions.map((action) => [action.name, action.rule]));

/** The plan's list: each group's actions by what they do; `off` are the changes that start off. */
const PLAN = {
  gmail_read: {
    reads:
      "search_mail read_message read_thread list_labels list_drafts read_draft save_attachment",
  },
  gmail_change: {
    changes:
      "label_message unlabel_message archive_message mark_read mark_unread star_message create_label update_label draft_message update_draft mark_spam unmark_spam restore_message",
    sends: "send_message",
    off: "trash_message trash_thread",
  },
  calendar: {
    reads: "list_calendars list_events search_events read_event free_busy",
    changes: "create_event update_event",
    sends: "invite_to_event respond_to_event",
    off: "delete_event",
  },
  drive: {
    reads:
      "search_files list_recent_files read_file save_file read_file_details list_file_permissions list_file_versions list_shared_drives",
    changes:
      "create_folder create_file rename_file move_file copy_file upload_file_version resolve_comment",
    sends: "share_file reply_to_comment request_access",
    off: "trash_file",
  },
  docs: {
    reads: "read_document",
    changes: "create_document append_to_document replace_in_document",
  },
  sheets: {
    reads: "read_sheet read_sheet_details",
    changes:
      "create_spreadsheet update_cells update_formulas append_rows add_tab rename_tab copy_tab insert_rows_or_columns",
    off: "clear_cells",
  },
};
const RULES = { reads: "allow", changes: "allow", sends: "ask", off: "never" };

/** The 22 actions Google had before, in the order they were offered. */
const BEFORE =
  "search_mail read_message save_attachment label_message draft_message send_message list_calendars list_events read_event free_busy create_event update_event search_files read_file save_file create_document append_to_document replace_in_document read_sheet create_spreadsheet update_cells append_rows".split(
    " ",
  );

describe("the Google row's 67 actions", () => {
  it("offers the plan's actions in its groups, each with its effect and the rule it starts at", async () => {
    const listed = googleRow(await signedIn()).actions.map(
      ({ name, group, effect, rule }) => `${group?.id} ${name} ${effect} ${rule}`,
    );
    const planned = Object.entries(PLAN).flatMap(([group, kinds]) =>
      Object.entries(kinds).flatMap(([kind, names]) =>
        names
          .split(" ")
          .map(
            (name) =>
              `${group} ${name} ${kind === "off" ? "changes" : kind} ${RULES[kind as keyof typeof RULES]}`,
          ),
      ),
    );
    expect(planned).toHaveLength(67);
    expect([...listed].sort()).toEqual([...planned].sort());
  });

  it("keeps every choice the person made on the 22 actions of the version before", async () => {
    const world = await signedIn();
    // What that version wrote for a sign-in where the person set send_message to Always allowed,
    // create_event and search_files to Asks you, and turned label_message and read_file off.
    const ref = "c-8e1ac0d5-1595-4650-8c41-c46e16d4971c";
    const wrote = {
      "connections.json": { google: { ref, account: STAND_IN_ACCOUNT } },
      "action-approvals.json": {
        [ref]: {
          send_message:
            '["Send a message from the captain\'s Gmail, with the same input as draft_message, so a reply names its subject. Where Gmail\'s server offers no sending to the account, it writes the draft instead, sends nothing and says so. Its approval state controls whether the host asks before sending.","sends"]',
        },
      },
      "chosen-asks.json": { [ref]: ["create_event", "search_files"] },
      "settings.json": { google: { off: ["label_message", "read_file"] } },
    };
    for (const [file, held] of Object.entries(wrote))
      writeFileSync(join(world.dir, file), JSON.stringify(held));
    const rules = rulesOf(world);
    const kept = Object.fromEntries(BEFORE.map((name) => [name, rules[name]]));
    expect(kept).toEqual({
      ...Object.fromEntries(BEFORE.map((name) => [name, "allow"])),
      label_message: "never",
      read_file: "never",
      create_event: "ask",
      search_files: "ask",
    });
    // A new action takes none of those choices: a send asks, and one that removes something is off.
    expect(rules).toMatchObject({ share_file: "ask", trash_message: "never", move_file: "allow" });
  });

  it("leaves each action that starts off alone when the person allows its whole group", async () => {
    const world = await signedIn();
    const row = googleRow(world);
    // Settings sends a group's choice for exactly these.
    const others = integrationGroupChosen(row.actions).map(({ name }) => name);
    world.integrations.setRules("google", {
      rule: "allow",
      actions: others,
      ...(row.runsRevision ? { expected: row.runsRevision } : {}),
    });
    const off = Object.entries(rulesOf(world)).filter(([, rule]) => rule === "never");
    expect(off.map(([name]) => name).sort()).toEqual(
      ["clear_cells", "delete_event", "trash_file", "trash_message", "trash_thread"].sort(),
    );
  });
});

const PERMIT = {
  from: "Lena Ortiz <lena@ortiz-studio.com>",
  subject: "Roof permit for October",
  text: "The roof permit came through. Can you send me the call sheet?",
};

describe("Gmail's new actions", () => {
  it("reads a whole conversation newest first, each message with its text", async () => {
    const world = await signedIn();
    const first = world.google.deliver(PERMIT);
    const second = world.google.deliver({
      ...PERMIT,
      subject: "Re: Roof permit for October",
      text: "Never mind, I found it.",
      threadId: first,
    });
    const read = await ran(world, "read_thread", { thread: first });
    expect(read.messages).toEqual([
      expect.objectContaining({ id: second, text: "Never mind, I found it." }),
      expect.objectContaining({ id: first, text: PERMIT.text }),
    ]);
  });

  it("lists the labels, makes one in a color, renames it, and takes it off a message", async () => {
    const world = await signedIn();
    const id = world.google.deliver({ ...PERMIT, labels: ["Label_7"] });
    expect((await ran(world, "list_labels", {})).labels).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "Label_7", name: "Travel" })]),
    );
    const made = await ran(world, "create_label", { name: "Shoots", color: "dark_green" });
    expect(lastCall(world)).toEqual({
      tool: "create_label",
      args: { displayName: "Shoots", colorPreset: "LABEL_COLOR_PRESET_DARK_GREEN" },
    });
    expect(made).toMatchObject({ name: "Shoots", color: "dark_green" });
    await ran(world, "update_label", { label: "shoots", name: "October shoot" });
    expect(world.google.labels.find((label) => label.id === made.id)?.name).toBe("October shoot");
    await ran(world, "unlabel_message", { id, labels: ["Travel"] });
    expect(world.google.mail.get(id)?.labelIds).not.toContain("Label_7");
  });

  it("refuses a label the mailbox has not, naming those it has, and changes nothing", async () => {
    const world = await signedIn();
    const id = world.google.deliver(PERMIT);
    const answer = await call(world, "unlabel_message", { id, labels: ["Weddings"] });
    expect(answer.refused).toBeDefined();
    expect(answer.text).toContain("Weddings");
    expect(world.google.calls("gmail").map(({ tool }) => tool)).not.toContain(
      "update_message_labels",
    );
  });

  it("archives, marks read and unread, and stars one message by its labels alone", async () => {
    const world = await signedIn();
    const id = world.google.deliver(PERMIT);
    const labels = () => world.google.mail.get(id)?.labelIds;
    await ran(world, "mark_read", { id });
    expect(labels()).toEqual(["CATEGORY_PERSONAL", "INBOX"]);
    await ran(world, "archive_message", { id });
    expect(labels()).toEqual(["CATEGORY_PERSONAL"]);
    await ran(world, "star_message", { id });
    await ran(world, "mark_unread", { id });
    expect(labels()).toEqual(["CATEGORY_PERSONAL", "STARRED", "UNREAD"]);
  });

  it("marks a message as spam and takes it out again, back to the inbox unless told not to", async () => {
    const world = await signedIn();
    const id = world.google.deliver(PERMIT);
    const labels = () => world.google.mail.get(id)?.labelIds;
    await ran(world, "mark_spam", { id });
    expect(labels()).toContain("SPAM");
    await ran(world, "unmark_spam", { id, inbox: false });
    expect(labels()).toEqual(["UNREAD", "CATEGORY_PERSONAL"]);
    await ran(world, "mark_spam", { id });
    await ran(world, "unmark_spam", { id });
    expect(labels()).toEqual(["UNREAD", "CATEGORY_PERSONAL", "INBOX"]);
  });

  it("moves a message or a whole conversation to the trash only once turned on, and brings one back", async () => {
    const world = await signedIn();
    const first = world.google.deliver(PERMIT);
    const second = world.google.deliver({ ...PERMIT, threadId: first });
    const inTrash = () =>
      [first, second].map((id) => world.google.mail.get(id)?.labelIds.includes("TRASH"));
    await ranOnceTurnedOn(world, "trash_message", { id: first });
    expect(inTrash()).toEqual([true, false]);
    await ran(world, "restore_message", { id: first });
    expect(world.google.mail.get(first)?.labelIds).toContain("INBOX");
    await ranOnceTurnedOn(world, "trash_thread", { thread: first });
    expect(inTrash()).toEqual([true, true]);
  });

  it("lists the drafts without their text, reads one, and changes only what the call names", async () => {
    const world = await signedIn();
    const made = await ran(world, "draft_message", {
      to: ["lena@ortiz-studio.com"],
      subject: "Call sheet",
      body: "Roof at 6am.",
    });
    const listed = await ran(world, "list_drafts", { max: 10 });
    expect(listed.drafts).toEqual([
      expect.objectContaining({ draft: made.draft, subject: "Call sheet" }),
    ]);
    expect(JSON.stringify(listed)).not.toContain("Roof at 6am.");
    await ran(world, "update_draft", { draft: made.draft, body: "Roof at 7am." });
    expect(await ran(world, "read_draft", { draft: made.draft })).toMatchObject({
      subject: "Call sheet",
      text: "Roof at 7am.",
    });
    expect(world.google.sent).toEqual([]);
  });
});

/** An event Lena made, to which the captain is invited. */
const invited = (world: GoogleWorld, calendar = "primary") =>
  world.google.calendar.change(calendar, {
    summary: "October shoot planning",
    description: "Confirm the shot list with Lena.",
    start: { dateTime: "2026-10-26T10:00:00-07:00", timeZone: "America/Los_Angeles" },
    end: { dateTime: "2026-10-26T11:00:00-07:00", timeZone: "America/Los_Angeles" },
    attendees: [{ email: "lena@ortiz-studio.com" }, { email: STAND_IN_ACCOUNT }],
  });

describe("Calendar's new actions", () => {
  it("finds events by what they are about", async () => {
    const world = await signedIn();
    const { id } = invited(world);
    const found = await ran(world, "search_events", { query: "shot list", max: 5 });
    expect(found.events).toEqual([expect.objectContaining({ id })]);
    expect(lastCall(world)).toEqual({
      tool: "search_events",
      args: { query: "shot list", pageSize: 5 },
    });
  });

  it("invites people only after the captain's card, keeping the guests already there and emailing them all", async () => {
    const world = await signedIn();
    const { id } = invited(world, STUDIO_CALENDAR);
    await sentAfterCard(world, "invite_to_event", {
      calendar: STUDIO_CALENDAR,
      id,
      guests: ["sam@ortiz-studio.com"],
    });
    expect(lastCall(world)).toEqual({
      tool: "update_event",
      args: {
        calendarId: STUDIO_CALENDAR,
        eventId: id,
        addedAttendees: [{ email: "sam@ortiz-studio.com" }],
        notificationLevel: "ALL",
      },
    });
    const guests = world.google.calendar.calendars.get(STUDIO_CALENDAR)?.get(id)?.attendees;
    expect(guests?.map((guest) => guest.email)).toEqual([
      "lena@ortiz-studio.com",
      STAND_IN_ACCOUNT,
      "sam@ortiz-studio.com",
    ]);
  });

  it("answers an invitation as the captain only after their card", async () => {
    const world = await signedIn();
    const { id } = invited(world);
    await sentAfterCard(world, "respond_to_event", {
      id,
      response: "tentative",
      comment: "May be ten minutes late.",
    });
    const guests = world.google.calendar.calendars.get("primary")?.get(id)?.attendees;
    expect(guests?.at(1)).toEqual({
      email: STAND_IN_ACCOUNT,
      responseStatus: "tentative",
      comment: "May be ten minutes late.",
    });
  });

  it("deletes an event only once turned on, telling no guest unless asked", async () => {
    const world = await signedIn();
    const { id } = invited(world);
    await ranOnceTurnedOn(world, "delete_event", { id });
    expect(lastCall(world)).toEqual({
      tool: "delete_event",
      args: { eventId: id, notificationLevel: "NONE" },
    });
    expect(world.google.calendar.calendars.get("primary")?.get(id)?.status).toBe("cancelled");
  });

  // The five actions of the quick Google Calendar row, a server the captain had added beside
  // built-in Google: signing in is Settings' own, and its other four are these reads.
  it("answers everything the quick Google Calendar row did: calendars, events and busy times", async () => {
    const world = await signedIn();
    const { id } = invited(world);
    const calendars = await ran(world, "list_calendars", {});
    expect(JSON.stringify(calendars)).toContain(STUDIO_CALENDAR);
    const day = { from: "2026-10-26T00:00:00-07:00", to: "2026-10-27T00:00:00-07:00" };
    const listed = await ran(world, "list_events", { ...day, max: 10 });
    expect(listed.events).toEqual([expect.objectContaining({ id })]);
    expect(await ran(world, "read_event", { id })).toMatchObject({
      summary: "October shoot planning",
      description: "Confirm the shot list with Lena.",
    });
    const free = JSON.stringify(await ran(world, "free_busy", { ...day, minutes: 60 }));
    // Busy from 10 to 11 in the morning in Los Angeles: one free time ends as it starts, the next starts as it ends.
    expect(free).toContain("2026-10-26T17:00:00.000Z");
    expect(free).toContain("2026-10-26T18:00:00.000Z");
  });
});
