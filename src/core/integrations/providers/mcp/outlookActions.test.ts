import {
  OUTLOOK_ACTION_SPECS,
  OUTLOOK_AREAS,
  OUTLOOK_MCP_TOOLS,
  type OutlookAccess,
  type OutlookArea,
  outlookRunsFor,
  outlookScopesFor,
  parseOutlookRuns,
} from "@shared/outlook";
import { afterEach, describe, expect, it } from "vitest";
import {
  outlookAccessFor as accessFor,
  outlookGraphWorld,
  SHARED_MAILBOX as SHARED,
} from "../../../../../tests/helpers/outlookGraphWorld";
import type { OutlookStandIn } from "../../../../../tests/helpers/outlookStandIn";
import { outlookActions } from "./outlookActions";
import {
  assertNotASendingRoute,
  assertRuleActionsSafe,
  OutlookGraphError,
  OutlookInvalidInputError,
} from "./outlookGraph";
import { signInToOutlook, validateOutlookScopes } from "./outlookSignIn";

/**
 * The captain's ask: separate, really atomic Outlook actions, so deleting,
 * moving and archiving each have their own switch and nothing can send mail,
 * purge, or forward. Each refusal below fails when its guard is removed.
 */

const standIns: OutlookStandIn[] = [];
afterEach(async () => {
  while (standIns.length > 0) await standIns.pop()?.close();
});

async function world(access?: OutlookAccess) {
  const made = await outlookGraphWorld(access);
  standIns.push(made.standIn);
  return made;
}

const INBOX_MESSAGE = "AAMkInboxMsg001=";
const folderId = (key: string) => `AAMkFolder${key}=`;

describe("Outlook atomic actions: what each one is", () => {
  // The approved list of INA-426: 45 actions in six groups, where drafts, moves and marks ask and
  // deletes, discarding a draft, automatic replies and rule changes start off.
  it("offers exactly the 45 planned actions, each in its group with its effect and whether it starts off", () => {
    const offered: Record<string, string[]> = {};
    for (const { name, group, effect, startsOff } of outlookActions(accessFor(OUTLOOK_AREAS))) {
      const kind = startsOff ? "off" : effect === "reads" ? "reads" : "asks";
      offered[group?.label ?? ""] = [...(offered[group?.label ?? ""] ?? []), `${name} ${kind}`];
    }
    expect(offered).toEqual({
      "Read mail": [
        "list_mail reads",
        "search_mail reads",
        "read_mail reads",
        "read_thread reads",
        "list_folders reads",
        "list_drafts reads",
        "list_attachments reads",
        "save_attachment reads",
        "list_categories reads",
      ],
      Drafts: [
        "create_draft asks",
        "reply_draft asks",
        "reply_all_draft asks",
        "forward_draft asks",
        "update_draft asks",
        "discard_draft off",
      ],
      "Tidy mail": [
        "move_mail asks",
        "archive_mail asks",
        "mark_read asks",
        "mark_unread asks",
        "flag_mail asks",
        "clear_flag asks",
        "complete_flag asks",
        "categorize_mail asks",
        "clear_categories asks",
        "create_folder asks",
        "rename_folder asks",
        "delete_mail off",
      ],
      People: [
        "read_profile reads",
        "search_contacts reads",
        "read_contact reads",
        "search_people reads",
        "search_directory reads",
      ],
      "Read calendar": [
        "list_calendars reads",
        "list_events reads",
        "read_event reads",
        "find_free_time reads",
      ],
      "Settings and rules": [
        "read_auto_reply reads",
        "read_working_hours reads",
        "read_language_and_time_zone reads",
        "list_rules reads",
        "set_auto_reply off",
        "turn_off_auto_reply off",
        "create_rule off",
        "update_rule off",
        "delete_rule off",
      ],
    });
    expect(OUTLOOK_MCP_TOOLS).toHaveLength(45);
  });
});

describe("Outlook delete and move: Deleted Items is the end of the road", () => {
  it("delete_mail moves the message to Deleted Items with a move request, never a DELETE", async () => {
    const { standIn, run } = await world();
    const mark = standIn.graphRequests.length;
    await run("delete_mail", { message_id: INBOX_MESSAGE });
    const sent = standIn.graphRequests.slice(mark);
    expect(sent.some((request) => request.method === "DELETE")).toBe(false);
    const move = sent.find((request) => request.url.includes("/move"));
    expect(move?.method).toBe("POST");
    expect(move?.body).toEqual({ destinationId: "deleteditems" });
    expect(standIn.forbiddenGraphRequests).toEqual([]);
  });

  it("move_mail refuses a Deleted Items or Recoverable Items name without any Graph request", async () => {
    const { standIn, run } = await world();
    for (const destination of ["deleteditems", "recoverableitemsdeletions"]) {
      const mark = standIn.graphRequests.length;
      await expect(
        run("move_mail", { message_id: INBOX_MESSAGE, destination }),
      ).rejects.toBeInstanceOf(OutlookGraphError);
      expect(standIn.graphRequests.slice(mark)).toEqual([]);
    }
  });

  it("move_mail refuses Deleted Items, Recoverable Items and their subfolders by name or by id, before any move", async () => {
    const { standIn, run } = await world();
    for (const destination of [
      "deleteditems",
      folderId("deleteditems"),
      "recoverableitemsdeletions",
      folderId("recoverableitemsdeletions"),
      folderId("trashold"),
    ]) {
      const mark = standIn.graphRequests.length;
      await expect(
        run("move_mail", { message_id: INBOX_MESSAGE, destination }),
      ).rejects.toBeInstanceOf(OutlookGraphError);
      expect(standIn.graphRequests.slice(mark).some((r) => r.url.includes("/move"))).toBe(false);
    }
  });

  it("move_mail moves to an ordinary folder and archive_mail to Archive", async () => {
    const { standIn, run } = await world();
    const folderOf = (id: string) => standIn.mailbox.messages.find((m) => m.id === id)?.folder;
    const moved = await run("move_mail", {
      message_id: INBOX_MESSAGE,
      destination: folderId("projects"),
    });
    expect(folderOf(String(moved.id))).toBe("projects");
    const archived = await run("archive_mail", { message_id: moved.id });
    expect(folderOf(String(archived.id))).toBe("archive");
    expect(standIn.forbiddenGraphRequests).toEqual([]);
  });

  it("move_mail refuses a Purges folder, a folder deep under Deleted Items and Recoverable Items by id", async () => {
    const { standIn, run } = await world();
    let parentKey = "deleteditems";
    for (let level = 0; level < 24; level++) {
      const key = `deep${level}`;
      standIn.mailbox.folders.push({ key, id: folderId(key), name: key, parentKey });
      parentKey = key;
    }
    for (const destination of [
      folderId("recoverableitemspurges"),
      folderId("recoverableitems"),
      folderId("deep23"),
      folderId("msgfolderroot"),
    ]) {
      await expect(
        run("move_mail", { message_id: INBOX_MESSAGE, destination }),
      ).rejects.toBeInstanceOf(OutlookGraphError);
    }
    expect(standIn.mailbox.messages.find((m) => m.id === INBOX_MESSAGE)?.folder).toBe("inbox");
  });

  it("move_mail refuses a folder whose parents never reach the top of the mailbox, whether they end or loop", async () => {
    const { standIn, run } = await world();
    standIn.mailbox.folders.push(
      { key: "orphan", id: folderId("orphan"), name: "Orphan", parentKey: "nowhere" },
      { key: "loopa", id: folderId("loopa"), name: "Loop A", parentKey: "loopb" },
      { key: "loopb", id: folderId("loopb"), name: "Loop B", parentKey: "loopa" },
    );
    for (const destination of [folderId("orphan"), folderId("loopa")]) {
      await expect(
        run("move_mail", { message_id: INBOX_MESSAGE, destination }),
      ).rejects.toBeInstanceOf(OutlookGraphError);
    }
    expect(standIn.mailbox.messages.find((m) => m.id === INBOX_MESSAGE)?.folder).toBe("inbox");
  });

  it("create_folder refuses Deleted Items or a folder under it as the parent, by name or by id", async () => {
    const { standIn, run } = await world();
    const before = standIn.mailbox.folders.length;
    for (const parent_folder of [
      "deleteditems",
      folderId("deleteditems"),
      folderId("trashold"),
      folderId("recoverableitemspurges"),
    ]) {
      await expect(run("create_folder", { name: "x", parent_folder })).rejects.toBeInstanceOf(
        OutlookGraphError,
      );
    }
    expect(standIn.mailbox.folders.length).toBe(before);
    await run("create_folder", { name: "Fine", parent_folder: "inbox" });
    expect(standIn.mailbox.folders.length).toBe(before + 1);
  });

  it("create_rule hands Graph a folder id, and refuses Deleted Items by name or by id", async () => {
    const { standIn, run } = await world();
    for (const move_to_folder of ["deleteditems", folderId("deleteditems"), folderId("trashold")]) {
      await expect(
        run("create_rule", { display_name: "x", from_addresses: ["a@x.example"], move_to_folder }),
      ).rejects.toBeInstanceOf(OutlookGraphError);
    }
    expect(standIn.mailbox.rules.length).toBe(0);
    await run("create_rule", {
      display_name: "Inbox rule",
      from_addresses: ["a@x.example"],
      move_to_folder: "archive",
    });
    const rule = standIn.mailbox.rules[0] as { actions?: { moveToFolder?: string } };
    expect(rule.actions?.moveToFolder).toBe(folderId("archive"));
  });
});

/** The mail clean-up's ask: tie a message to its thread, open it in Outlook and see where an answer goes. */
describe("Outlook mail answers its thread, its link and its reply address", () => {
  const LINK_START = "https://outlook.office365.com/owa/?ItemID=";
  const LINK_END = "&exvsurl=1&viewmodel=ReadMessageItem";
  const REFERENCES = {
    replyTo: ["Project desk <projects@contoso.example>"],
    conversationId: "AAQkAGConversation001=",
    internetMessageId: "<AM0PR04MB0001@eurprd04.prod.outlook.com>",
    webLink: `${LINK_START}AAMkInboxMsg001%3D${LINK_END}`,
    folderId: folderId("inbox"),
  };

  it("list_mail and read_mail answer the same thread, link, reply address and folder", async () => {
    const { run } = await world();
    const { messages } = await run("list_mail", { folder: "inbox" });
    expect(messages).toEqual([expect.objectContaining(REFERENCES)]);
    expect(await run("read_mail", { message_id: INBOX_MESSAGE })).toMatchObject(REFERENCES);
  });

  it("archive_mail answers the link of the archived copy, not of the message it replaced", async () => {
    const { run } = await world();
    const archived = await run("archive_mail", { message_id: INBOX_MESSAGE });
    expect(archived.id).not.toBe(INBOX_MESSAGE);
    expect(archived.webLink).toBe(
      `${LINK_START}${encodeURIComponent(String(archived.id))}${LINK_END}`,
    );
  });

  it("leaves out a link that is not Outlook's own, and still answers the rest", async () => {
    const { standIn, run } = await world();
    const message = standIn.mailbox.messages.find((m) => m.id === INBOX_MESSAGE);
    if (!message) throw new Error("the stand-in has no inbox message");
    message.webLink = "https://outlook.office.com.evil.example/owa/";
    const { messages } = await run("list_mail", { folder: "inbox" });
    const answers = [
      ...(messages as Record<string, unknown>[]),
      await run("read_mail", { message_id: INBOX_MESSAGE }),
      await run("archive_mail", { message_id: INBOX_MESSAGE }),
    ];
    expect(answers).toHaveLength(3);
    for (const answer of answers) {
      expect(answer.id).toBeTruthy();
      expect(answer).not.toHaveProperty("webLink");
    }
  });

  it("move, delete, mark, flag and categorize answer none of them, though Graph returns the whole message", async () => {
    const { run } = await world();
    const message_id = INBOX_MESSAGE;
    const moved = await run("move_mail", { message_id, destination: folderId("projects") });
    const answers = [
      moved,
      await run("mark_read", { message_id: moved.id }),
      await run("flag_mail", { message_id: moved.id }),
      await run("categorize_mail", { message_id: moved.id, categories: ["Done"] }),
      await run("delete_mail", { message_id: moved.id }),
    ];
    for (const answer of answers) {
      for (const field of ["replyTo", "conversationId", "internetMessageId", "webLink"]) {
        expect(answer).not.toHaveProperty(field);
      }
    }
  });
});

describe("Outlook never sends, forwards or redirects", () => {
  it("refuses sending routes before any request", () => {
    for (const path of ["me/sendMail", "me/messages/x/send", "me/messages/x/forward"]) {
      expect(() => assertNotASendingRoute(path)).toThrow(/never sends mail/);
    }
    expect(() => assertNotASendingRoute("me/messages/x/move")).not.toThrow();
  });

  it("refuses rule actions that forward, redirect, copy or delete", () => {
    for (const action of [
      "forwardTo",
      "forwardAsAttachmentTo",
      "redirectTo",
      "delete",
      "permanentDelete",
    ]) {
      expect(() => assertRuleActionsSafe({ [action]: true })).toThrow(OutlookGraphError);
    }
    expect(() => assertRuleActionsSafe({ markAsRead: true })).not.toThrow();
  });

  it("create_rule rejects a forward or redirect field in the schema, and sends nothing", async () => {
    const { standIn, run } = await world();
    const mark = standIn.graphRequests.length;
    await expect(
      run("create_rule", { display_name: "x", forward_to: ["a@x.example"] }),
    ).rejects.toBeInstanceOf(OutlookInvalidInputError);
    expect(standIn.graphRequests.length).toBe(mark);
  });

  it("creates, lists and deletes a safe rule", async () => {
    const { standIn, run } = await world();
    await run("create_rule", {
      display_name: "Tidy newsletters",
      from_addresses: ["news@vendor.example"],
      mark_as_read: true,
    });
    expect(standIn.mailbox.rules.length).toBe(1);
    const listed = (await run("list_rules", {})) as { rules: { id: string }[] };
    await run("delete_rule", { rule_id: listed.rules[0]?.id });
    expect(standIn.mailbox.rules.length).toBe(0);
    expect(standIn.forbiddenGraphRequests).toEqual([]);
  });

  it("update_draft refuses a message that is not a draft", async () => {
    const { standIn, run } = await world();
    const mark = standIn.graphRequests.length;
    await expect(
      run("update_draft", { message_id: INBOX_MESSAGE, subject: "Changed" }),
    ).rejects.toBeInstanceOf(OutlookGraphError);
    expect(standIn.graphRequests.slice(mark).some((r) => r.method === "PATCH")).toBe(false);
  });
});

describe("Outlook areas and shared mailboxes", () => {
  it("refuses a shared mailbox that is not on the row's list before any request", async () => {
    const { standIn, run } = await world();
    const mark = standIn.graphRequests.length;
    await expect(run("list_mail", { mailbox: "other@contoso.example" })).rejects.toThrow(
      /shared mailbox list/,
    );
    expect(standIn.graphRequests.length).toBe(mark);
  });

  it("reads a listed shared mailbox", async () => {
    const { standIn, run } = await world();
    await run("list_mail", { mailbox: SHARED });
    expect(standIn.graphRequests.at(-1)?.url).toContain(`users/${encodeURIComponent(SHARED)}`);
  });

  it("refuses an action whose area was not ticked, telling the person to sign in again, before any request", async () => {
    const access = accessFor([]);
    const { standIn, run } = await world(access);
    const mark = standIn.graphRequests.length;
    await expect(run("list_events", { start: "2026-12-21", end: "2026-12-22" })).rejects.toThrow(
      /sign in again/i,
    );
    await expect(run("read_auto_reply", {})).rejects.toThrow(/sign in again/i);
    await expect(run("search_people", { query: "sam" })).rejects.toThrow(/sign in again/i);
    expect(standIn.graphRequests.length).toBe(mark);
  });

  it("refuses every unticked area's actions and any shared mailbox even when Microsoft granted every permission", async () => {
    const granted: OutlookAccess = { ...accessFor(OUTLOOK_AREAS, "work", [SHARED]), areas: [] };
    const { standIn, run } = await world(granted);
    const mark = standIn.graphRequests.length;
    const range = { start: "2026-12-21", end: "2026-12-22" };
    await expect(run("list_events", range)).rejects.toThrow(/calendar area/);
    await expect(run("search_contacts", { query: "sam" })).rejects.toThrow(/people area/);
    await expect(run("search_people", { query: "sam" })).rejects.toThrow(/people area/);
    await expect(run("read_auto_reply", {})).rejects.toThrow(/settings area/);
    await expect(run("turn_off_auto_reply", {})).rejects.toThrow(/settings area/);
    await expect(run("list_mail", { mailbox: SHARED })).rejects.toThrow(/shared mailboxes area/);
    expect(standIn.graphRequests.length).toBe(mark);
  });

  it("gives the mailbox settings and rules no shared mailbox argument", async () => {
    const { standIn, run } = await world();
    const mark = standIn.graphRequests.length;
    await expect(run("list_rules", { mailbox: SHARED })).rejects.toBeInstanceOf(
      OutlookInvalidInputError,
    );
    await expect(run("read_auto_reply", { mailbox: SHARED })).rejects.toBeInstanceOf(
      OutlookInvalidInputError,
    );
    expect(standIn.graphRequests.length).toBe(mark);
  });

  it("turning automatic replies off leaves the audience the person chose", async () => {
    const { standIn, run } = await world();
    const audience = () =>
      (standIn.mailbox.mailboxSettings.automaticRepliesSetting as Record<string, unknown>)
        .externalAudience;
    await run("set_auto_reply", { status: "alwaysEnabled", external_audience: "contactsOnly" });
    expect(audience()).toBe("contactsOnly");
    await run("turn_off_auto_reply", {});
    expect(audience()).toBe("contactsOnly");
  });

  it("an older row with only mail access still reads mail and marks the new areas unavailable", async () => {
    const older: OutlookAccess = {
      account: "alex@contoso.example",
      mailboxType: "work",
      scopes: ["mail.readwrite", "user.read"],
      areas: [],
      mailboxes: [],
    };
    const { run } = await world(older);
    await expect(run("list_mail", {})).resolves.toMatchObject({ folder: "inbox" });
    await expect(run("list_events", { start: "2026-12-21", end: "2026-12-22" })).rejects.toThrow(
      /sign in again/i,
    );
  });

  it("a personal account gets no shared mailbox and no directory search", async () => {
    const { run } = await world(accessFor(OUTLOOK_AREAS, "personal"));
    await expect(run("list_mail", { mailbox: SHARED })).rejects.toThrow(/personal Outlook\.com/);
    await expect(run("search_directory", { query: "sam" })).rejects.toThrow(
      /personal Outlook\.com/,
    );
  });
});

describe("Outlook sign-in asks only for what was ticked and refuses what it must not use", () => {
  /** The areas a person can tick, in every combination. */
  const everyChoice = OUTLOOK_AREAS.reduce<OutlookArea[][]>(
    (choices, area) => [...choices, ...choices.map((ticked) => [...ticked, area])],
    [[]],
  );
  const BASICS = ["openid", "profile", "email", "offline_access", "User.Read", "Mail.ReadWrite"];

  // INA-426: the 45 actions need no new Microsoft permission, so these are the lists the 25 asked.
  it("asks for the ticked areas' permissions and no others", () => {
    const added = (areas: OutlookArea[], type: "work" | "personal" = "work") => {
      const scopes = outlookScopesFor(areas, type);
      expect(scopes.slice(0, BASICS.length)).toEqual(BASICS);
      return scopes.slice(BASICS.length);
    };
    expect(added([])).toEqual([]);
    expect(added(["shared"])).toEqual(["Mail.ReadWrite.Shared"]);
    expect(added(["people"])).toEqual(["Contacts.Read", "People.Read", "User.ReadBasic.All"]);
    expect(added(["calendar"])).toEqual(["Calendars.Read"]);
    expect(added(["settings"])).toEqual(["MailboxSettings.ReadWrite"]);
    expect(added([...OUTLOOK_AREAS])).toEqual([
      "Mail.ReadWrite.Shared",
      "Contacts.Read",
      "Contacts.Read.Shared",
      "People.Read",
      "User.ReadBasic.All",
      "Calendars.Read",
      "Calendars.Read.Shared",
      "MailboxSettings.ReadWrite",
    ]);
    expect(added([...OUTLOOK_AREAS], "personal")).toEqual([
      "Contacts.Read",
      "People.Read",
      "Calendars.Read",
      "MailboxSettings.ReadWrite",
    ]);
  });

  it("never asks Microsoft to send mail or change a calendar, whatever is ticked", async () => {
    const { standIn } = await world();
    const asked: string[] = [];
    for (const areas of everyChoice)
      for (const mailboxType of ["work", "personal"] as const)
        await signInToOutlook({
          name: "Outlook",
          config:
            mailboxType === "work"
              ? { mailboxType, tenantId: standIn.workTenantId, areas, mailboxes: [] }
              : { mailboxType, tenantId: "consumers", areas, mailboxes: [] },
          clientId: standIn.clientId,
          authBaseUrl: standIn.origin,
          signal: AbortSignal.timeout(10_000),
          now: Date.now,
          open: async (url) => {
            asked.push(new URL(url).searchParams.get("scope") ?? "");
            await standIn.completeAuthorize(url);
          },
        });
    expect(asked).toHaveLength(32);
    for (const scope of asked) {
      expect(scope.split(" ")).toEqual(expect.arrayContaining(BASICS));
      expect(scope).not.toMatch(/Mail\.Send|Calendars\.ReadWrite|Contacts\.ReadWrite/i);
    }
  });

  it("asks at sign-in for every permission an action needs, so none runs on one never asked", () => {
    for (const spec of OUTLOOK_ACTION_SPECS) {
      const lower = (areas: OutlookArea[]) =>
        outlookScopesFor(areas, "work").map((scope) => scope.toLowerCase());
      const own = spec.area ? [spec.area] : [];
      expect(lower(own), spec.name).toEqual(expect.arrayContaining([...spec.needs]));
      expect(lower([...own, "shared"]), spec.name).toEqual(
        expect.arrayContaining([...(spec.sharedNeeds ?? [])]),
      );
    }
  });

  it("refuses a grant carrying a sending, writing-contacts, calendar-writing or .All scope", () => {
    const base = "openid profile offline_access Mail.ReadWrite";
    for (const bad of [
      "Mail.Send",
      "Mail.Send.Shared",
      "Calendars.ReadWrite",
      "Contacts.ReadWrite",
      "Mail.ReadWrite.All",
      "Directory.Read.All",
    ]) {
      expect(() => validateOutlookScopes(`${base} ${bad}`)).toThrow();
    }
    expect(validateOutlookScopes(`${base} Calendars.Read`)).toContain("calendars.read");
  });

  it("keeps the ticked areas and shared mailboxes on the runs line", () => {
    const runs = outlookRunsFor({
      mailboxType: "work",
      tenantId: "11111111-2222-3333-4444-555555555555",
      areas: ["calendar"],
      mailboxes: [SHARED],
    });
    expect(parseOutlookRuns(runs)).toMatchObject({ areas: ["calendar"], mailboxes: [SHARED] });
  });
});
