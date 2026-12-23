import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { OUTLOOK_AREAS } from "@shared/outlook";
import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { outlookAccessFor } from "../../../../../tests/helpers/outlookGraphWorld";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import type { IntegrationActionSpec } from "../../binding";
import { IntegrationsService } from "../../service";
import { IntegrationSettingsStore } from "../../store";
import { OUTLOOK_SPLITS, outlookActions } from "./outlookActions";

/**
 * Source: the approved plan of INA-426. "Each old call resolves to exactly
 * one new action and follows that action's rule": Always allowed on a broad
 * read carries to the reads it covered, Off stays Off, an Off action is
 * never bypassed, and read_mailbox_settings keeps working as an old name.
 */

const loose = z.record(z.string(), z.unknown());
const old = (
  name: string,
  effect: "reads" | "changes",
  description: string,
): IntegrationActionSpec => ({ name, label: name, effect, description, input: loose });

/** The actions of the build before the 45 that did more than one thing, with the words it shipped. */
const EARLIER: IntegrationActionSpec[] = [
  old(
    "list_mail",
    "reads",
    "List or search messages in an Outlook folder (inbox, drafts, sentitems, deleteditems, archive, junkemail, outbox or a folder_id from list_folders). Returns bounded metadata and body previews only; use read_mail with a returned message_id to read one message.",
  ),
  old(
    "read_mail",
    "reads",
    "Read one message by its message_id from list_mail. Returns bounded plain text and metadata only; never fetches attachments.",
  ),
  old(
    "read_mailbox_settings",
    "reads",
    "Read the mailbox's automatic reply state, time zone, language and working hours.",
  ),
  old("mark_read", "changes", "Mark a message read (the default) or unread."),
  old("flag_mail", "changes", "Flag a message, mark its flag complete, or clear the flag."),
  old("categorize_mail", "changes", "Set the categories of a message, replacing the ones it had."),
  {
    ...old(
      "reply_draft",
      "changes",
      "Save a reply (or reply-all) draft to a message by its message_id, with an optional comment above the quoted text. Only saves a draft: nothing is ever sent.",
    ),
    noLasting: true,
  },
  {
    ...old(
      "set_auto_reply",
      "changes",
      "Turn automatic replies off, always on, or on for a schedule, with messages for people inside and outside the organization. While on, Outlook answers senders for the person.",
    ),
    noLasting: true,
    startsOff: true,
  },
];

const ID = "mcp-outlook";
const MESSAGE = { message_id: "AAMkInboxMsg001=" };

function outlook() {
  const root = join(scratchDir("fm-outlook-splits-"), "integrations");
  mkdirSync(root, { recursive: true });
  const ran: [string, unknown][] = [];
  const kept = new Map<string, IntegrationAsk>();
  const start = (build: "earlier" | "now") =>
    new IntegrationsService({
      bindings: [
        {
          kind: "mcp",
          connections: () => [
            {
              id: ID,
              account: "alex@contoso.example",
              health: "ok",
              actions: build === "now" ? outlookActions(outlookAccessFor(OUTLOOK_AREAS)) : EARLIER,
              ...(build === "now" ? { splits: OUTLOOK_SPLITS } : {}),
            },
          ],
          check: async () => {},
          remove: () => {},
          call: async (_id, action, input) => {
            ran.push([action, input]);
            return { text: "Ran." };
          },
        },
      ],
      store: new IntegrationSettingsStore(root),
      asks: {
        keep: (_taskId, ask) => void kept.set(ask.id, ask),
        present: () => {},
        take: () => ({ refused: "absent" }),
        record: () => {},
      },
    });
  const call = (service: IntegrationsService, action: string, input: unknown) =>
    service.forTask("task-1").call(ID, action, input, undefined, "The captain asked.");
  return { start, ran, kept, call };
}

const rules = (service: IntegrationsService) =>
  Object.fromEntries(
    service
      .view()
      .integrations.find((row) => row.id === ID)
      ?.actions.map((action) => [action.name, action.rule]) ?? [],
  );

/** Settings turns on an action that starts off by naming the tool its row showed. */
function turnOn(service: IntegrationsService, ...names: string[]): void {
  const shown = service.view().integrations.find((row) => row.id === ID)?.actions ?? [];
  const tools = shown.filter((action) => names.includes(action.name));
  service.configure(ID, {
    actions: Object.fromEntries(tools.map(({ name }) => [name, true])),
    actionTools: Object.fromEntries(tools.map(({ name, tool }) => [name, tool as string])),
  });
}

describe("an Outlook row that had the earlier build's choices", () => {
  it("keeps Always allowed on each read it covered, and gives none to a change it did not name", () => {
    const f = outlook();
    const before = f.start("earlier");
    for (const name of ["list_mail", "read_mailbox_settings", "mark_read"])
      before.setRule(ID, name, true);
    expect(rules(f.start("now"))).toMatchObject({
      list_mail: "allow",
      search_mail: "allow",
      list_drafts: "allow",
      read_auto_reply: "allow",
      read_working_hours: "allow",
      read_language_and_time_zone: "allow",
      mark_read: "allow",
      mark_unread: "ask",
      read_mail: "ask",
      read_thread: "ask",
      save_attachment: "ask",
      turn_off_auto_reply: "never",
    });
  });

  it("keeps Off on everything an action it turned off used to do", () => {
    const f = outlook();
    f.start("earlier").configure(ID, {
      actions: {
        list_mail: false,
        read_mailbox_settings: false,
        reply_draft: false,
        mark_read: false,
        flag_mail: false,
        categorize_mail: false,
      },
    });
    const now = rules(f.start("now"));
    const off = Object.keys(now).filter((name) => now[name] === "never");
    expect(off.sort()).toEqual(
      [
        ...["list_mail", "search_mail", "list_drafts"],
        ...["read_auto_reply", "read_working_hours", "read_language_and_time_zone"],
        ...["reply_draft", "reply_all_draft"],
        ...["mark_read", "mark_unread"],
        ...["flag_mail", "clear_flag", "complete_flag"],
        ...["categorize_mail", "clear_categories"],
        // These start off on every row.
        ...["discard_draft", "delete_mail", "set_auto_reply", "turn_off_auto_reply"],
        ...["create_rule", "update_rule", "delete_rule"],
      ].sort(),
    );
    // Nothing is moved: the earlier build, opened again, still finds its own actions off.
    expect(rules(f.start("earlier"))).toMatchObject({ list_mail: "never", read_mail: "ask" });
  });

  it("does not turn on sending automatic replies off for a row that had set_auto_reply on", () => {
    const f = outlook();
    f.start("earlier").configure(ID, { actions: { set_auto_reply: true } });
    expect(rules(f.start("now"))).toMatchObject({
      set_auto_reply: "ask",
      turn_off_auto_reply: "never",
    });
  });

  it("takes each choice alone once the person changes one, across a restart", () => {
    const f = outlook();
    f.start("earlier").configure(ID, { actions: { mark_read: false } });
    f.start("now").configure(ID, { actions: { mark_unread: true } });
    expect(rules(f.start("now"))).toMatchObject({ mark_read: "never", mark_unread: "ask" });
    f.start("now").configure(ID, { actions: { mark_read: true, mark_unread: false } });
    expect(rules(f.start("now"))).toMatchObject({ mark_read: "ask", mark_unread: "never" });
  });

  it("turns off the narrower action alone, on a row with no earlier choice", () => {
    const f = outlook();
    f.start("now").configure(ID, { actions: { flag_mail: false } });
    expect(rules(f.start("now"))).toMatchObject({
      flag_mail: "never",
      clear_flag: "ask",
      complete_flag: "ask",
    });
  });
});

describe("a call written for an earlier Outlook action", () => {
  const { message_id } = MESSAGE;
  it.each([
    [
      "list_mail",
      { folder: "archive", limit: 5 },
      "list_mail",
      { folder: "archive", limit: 5, skip: 0 },
    ],
    [
      "list_mail",
      { search: "budget" },
      "search_mail",
      { folder: "inbox", query: "budget", limit: 10 },
    ],
    [
      "list_mail",
      { folder: "archive", search: "budget", skip: 0 },
      "search_mail",
      { folder: "archive", query: "budget", limit: 10 },
    ],
    ["reply_draft", { message_id, reply_all: false }, "reply_draft", { message_id, comment: "" }],
    [
      "reply_draft",
      { message_id, reply_all: true },
      "reply_all_draft",
      { message_id, comment: "" },
    ],
    ["mark_read", { message_id }, "mark_read", { message_id }],
    ["mark_read", { message_id, is_read: true }, "mark_read", { message_id }],
    ["mark_read", { message_id, is_read: false }, "mark_unread", { message_id }],
    ["flag_mail", { message_id, status: "flagged" }, "flag_mail", { message_id }],
    ["flag_mail", { message_id, status: "complete" }, "complete_flag", { message_id }],
    ["flag_mail", { message_id, status: "notFlagged" }, "clear_flag", { message_id }],
    ["categorize_mail", { message_id, categories: [] }, "clear_categories", { message_id }],
    ["set_auto_reply", { status: "disabled" }, "turn_off_auto_reply", {}],
    [
      "set_auto_reply",
      { status: "alwaysEnabled", internal_message: "Away." },
      "set_auto_reply",
      { status: "alwaysEnabled", internal_message: "Away." },
    ],
    ["read_mailbox_settings", {}, "read_auto_reply", {}],
  ])("%s %j runs as %s", async (name, input, action, reached) => {
    const f = outlook();
    const service = f.start("now");
    turnOn(service, "set_auto_reply", "turn_off_auto_reply");
    await f.call(service, name, input);
    const [ask] = f.kept.values();
    expect(ask?.action).toBe(action);
    expect(JSON.parse(ask?.input ?? "null")).toEqual(reached);
  });

  it("is refused where its new action is off, though the name it was called by is always allowed", async () => {
    const f = outlook();
    f.start("earlier").setRule(ID, "list_mail", true);
    const service = f.start("now");
    service.configure(ID, { actions: { search_mail: false, clear_flag: false } });
    service.setRule(ID, "flag_mail", true);

    await f.call(service, "list_mail", { folder: "inbox" });
    await f.call(service, "flag_mail", { message_id, status: "flagged" });
    expect(f.ran.map(([action]) => action)).toEqual(["list_mail", "flag_mail"]);
    for (const [name, input, off] of [
      ["list_mail", { search: "budget" }, "search_mail"],
      ["flag_mail", { message_id, status: "notFlagged" }, "clear_flag"],
      ["set_auto_reply", { status: "disabled" }, "turn_off_auto_reply"],
    ] as const)
      expect(await f.call(service, name, input)).toMatchObject({
        refused: "refused",
        text: expect.stringContaining(`${off} is off`),
      });
    expect(f.ran).toHaveLength(2);
  });

  it("is refused as invalid when its input fits no action, and runs nothing", async () => {
    const f = outlook();
    const service = f.start("now");
    for (const [name, input] of [
      ["flag_mail", { message_id, status: "constructor" }],
      ["mark_read", { message_id, is_read: "no" }],
      ["list_mail", { search: "budget", skip: 10 }],
      ["read_mailbox_settings", { mailbox: "team@contoso.example" }],
    ] as const)
      expect(await f.call(service, name, input), name).toMatchObject({ refused: "invalid" });
    expect(f.ran).toEqual([]);
    expect(f.kept.size).toBe(0);
  });
});

describe("a panel whose manifest names an earlier Outlook action", () => {
  // The plan's "gains none": the narrower action's name in a manifest is that action alone.
  it("still makes the calls that action took, and gains none of the actions split from it", async () => {
    const f = outlook();
    f.start("earlier").setRule(ID, "list_mail", true);
    const service = f.start("now");
    const panel = service.forPanel({
      key: "workspace:mail",
      title: "Mail",
      uses: [{ integration: ID, actions: ["list_mail"], why: "Shows your mail." }],
    });
    await panel.call(ID, "list_mail", { folder: "inbox" });
    await panel.call(ID, "list_mail", { search: "budget" });
    expect(f.ran.map(([action]) => action)).toEqual(["list_mail", "search_mail"]);
    expect(await panel.call(ID, "read_mail", MESSAGE)).toMatchObject({ refused: "refused" });

    expect(await panel.call(ID, "search_mail", { query: "budget" })).toMatchObject({
      refused: "refused",
    });
    expect(panel.show(ID, "list_drafts")).toMatchObject({ refused: "refused" });
    const shown = panel.show(ID) as { actions: { name: string }[] };
    expect(shown.actions.map((action) => action.name)).toEqual(["list_mail"]);
    expect(f.ran).toHaveLength(2);
  });
});
