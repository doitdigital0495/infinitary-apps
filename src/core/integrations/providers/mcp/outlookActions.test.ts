import {
  OUTLOOK_AREAS,
  OUTLOOK_MCP_TOOLS,
  type OutlookAccess,
  outlookRunsFor,
  outlookScopesFor,
  parseOutlookRuns,
} from "@shared/outlook";
import { afterEach, describe, expect, it } from "vitest";
import {
  type OutlookStandIn,
  startOutlookStandIn,
} from "../../../../../tests/helpers/outlookStandIn";
import {
  assertNotASendingRoute,
  assertRuleActionsSafe,
  executeOutlookGraph,
  OutlookGraphError,
  OutlookInvalidInputError,
} from "./outlookGraph";
import { signInToOutlook, validateOutlookScopes } from "./outlookSignIn";

/**
 * The captain's ask: separate, really atomic Outlook actions, so deleting,
 * moving and archiving each have their own switch and nothing can send mail,
 * purge, or forward. Each refusal below fails when its guard is removed.
 */

const SHARED = "team@contoso.example";
const standIns: OutlookStandIn[] = [];
afterEach(async () => {
  while (standIns.length > 0) await standIns.pop()?.close();
});

function accessFor(
  areas: readonly (typeof OUTLOOK_AREAS)[number][],
  mailboxType: "work" | "personal" = "work",
  mailboxes: string[] = [],
): OutlookAccess {
  return {
    account: "alex@contoso.example",
    mailboxType,
    scopes: outlookScopesFor(areas, mailboxType).map((scope) => scope.toLowerCase()),
    areas: [...areas],
    mailboxes,
  };
}

async function world(access: OutlookAccess = accessFor(OUTLOOK_AREAS, "work", [SHARED])) {
  const standIn = await startOutlookStandIn();
  standIns.push(standIn);
  const issued = await signInToOutlook({
    name: "Outlook",
    config:
      access.mailboxType === "work"
        ? {
            mailboxType: "work",
            tenantId: standIn.workTenantId,
            areas: [...OUTLOOK_AREAS],
            mailboxes: [...access.mailboxes],
          }
        : {
            mailboxType: "personal",
            tenantId: "consumers",
            areas: [...OUTLOOK_AREAS],
            mailboxes: [],
          },
    clientId: standIn.clientId,
    authBaseUrl: standIn.origin,
    signal: AbortSignal.timeout(10_000),
    now: Date.now,
    open: async (url) => {
      await standIn.completeAuthorize(url);
    },
  });
  const run = async (op: string, input: unknown) =>
    JSON.parse(
      await executeOutlookGraph(op, input, issued.accessToken, {
        graphBaseUrl: standIn.origin,
        access,
      }),
    ) as Record<string, unknown>;
  const requestsAfter = (mark: number) => standIn.graphRequests.slice(mark);
  return { standIn, run, requestsAfter, token: issued.accessToken };
}

const INBOX_MESSAGE = "AAMkInboxMsg001=";
const folderId = (key: string) => `AAMkFolder${key}=`;

describe("Outlook atomic actions: what each one is", () => {
  it("serves exactly the 25 planned actions and no send or purge action", () => {
    expect(OUTLOOK_MCP_TOOLS.map((tool) => tool.name)).toEqual([
      "list_mail",
      "read_mail",
      "list_folders",
      "create_draft",
      "reply_draft",
      "forward_draft",
      "update_draft",
      "move_mail",
      "archive_mail",
      "mark_read",
      "flag_mail",
      "categorize_mail",
      "create_folder",
      "delete_mail",
      "read_profile",
      "search_contacts",
      "search_people",
      "search_directory",
      "list_events",
      "find_free_time",
      "read_mailbox_settings",
      "set_auto_reply",
      "list_rules",
      "create_rule",
      "delete_rule",
    ]);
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
      await run("flag_mail", { message_id: moved.id, status: "flagged" }),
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
    await expect(run("read_mailbox_settings", {})).rejects.toThrow(/sign in again/i);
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
    await expect(run("read_mailbox_settings", {})).rejects.toThrow(/settings area/);
    await expect(run("set_auto_reply", { status: "disabled" })).rejects.toThrow(/settings area/);
    await expect(run("list_mail", { mailbox: SHARED })).rejects.toThrow(/shared mailboxes area/);
    expect(standIn.graphRequests.length).toBe(mark);
  });

  it("gives the mailbox settings and rules no shared mailbox argument", async () => {
    const { standIn, run } = await world();
    const mark = standIn.graphRequests.length;
    await expect(run("list_rules", { mailbox: SHARED })).rejects.toBeInstanceOf(
      OutlookInvalidInputError,
    );
    await expect(run("read_mailbox_settings", { mailbox: SHARED })).rejects.toBeInstanceOf(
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
    await run("set_auto_reply", { status: "disabled" });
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
  it("asks for the ticked areas' permissions and no others", () => {
    const none = outlookScopesFor([], "work");
    expect(none).not.toContain("Calendars.Read");
    expect(none).toContain("Mail.ReadWrite");
    expect(outlookScopesFor(["calendar"], "work")).toContain("Calendars.Read");
    expect(outlookScopesFor(["calendar"], "work")).not.toContain("Calendars.Read.Shared");
    expect(outlookScopesFor(["calendar", "shared"], "work")).toContain("Calendars.Read.Shared");
    expect(outlookScopesFor(["settings"], "work")).toContain("MailboxSettings.ReadWrite");
    expect(outlookScopesFor(OUTLOOK_AREAS, "work")).toHaveLength(14);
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
