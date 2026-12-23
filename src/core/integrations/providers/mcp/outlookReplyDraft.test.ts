import { afterEach, describe, expect, it } from "vitest";
import { outlookGraphWorld, SHARED_MAILBOX } from "../../../../../tests/helpers/outlookGraphWorld";
import { type OutlookStandIn, sourceOf } from "../../../../../tests/helpers/outlookStandIn";
import { OutlookInvalidInputError } from "./outlookGraph";

/**
 * Source: INA-584, the captain's "respons op originele mail, niet een losse
 * nieuwe mail": a draft in the person's own mailbox answers a mail received
 * in a shared one.
 */

const standIns: OutlookStandIn[] = [];
afterEach(async () => {
  while (standIns.length > 0) await standIns.pop()?.close();
});

async function world() {
  const made = await outlookGraphWorld();
  standIns.push(made.standIn);
  return made;
}

const ORIGINAL = "<AM0PR04MB0001@eurprd04.prod.outlook.com>";
const FIRST = "<CAF1a2b3c4d5@mail.gmail.com>";
const SECOND = "<VI1PR08MB2002@eurprd08.prod.outlook.com>";
const QUOTED =
  "<p>Beste Sam, waar vindt het plaats?</p><hr><p>Van: Sam Lee &lt;sam@contoso.example&gt;</p><blockquote>Agenda: café, €450 &amp; meer</blockquote>";
const reply = (more: Record<string, unknown> = {}) => ({
  subject: "RE: Q4 Project Sync",
  body: QUOTED,
  body_type: "html",
  to: ["projects@contoso.example"],
  in_reply_to: ORIGINAL,
  ...more,
});
/** A header of the saved draft's source, its folded lines joined. */
const header = (source: string, name: string) =>
  new RegExp(`^${name}: ((?:.|\r\n )*)\r\n(?! )`, "m").exec(source)?.[1]?.replaceAll("\r\n ", " ");
const drafts = (standIn: OutlookStandIn) =>
  standIn.messages.filter((each) => each.id.startsWith("AAMkDraftCreated"));

describe("a draft that answers a mail from another mailbox", () => {
  it("sits unsent in the person's own Drafts, names the original and keeps the quote", async () => {
    const { standIn, run } = await world();
    const original = await run("read_mail", {
      message_id: "AAMkInboxMsg001=",
      mailbox: SHARED_MAILBOX,
    });
    expect(original.internetMessageId).toBe(ORIGINAL);
    const answer = await run(
      "create_draft",
      reply({ in_reply_to: original.internetMessageId as string }),
    );

    expect(answer).toMatchObject({ isDraft: true, replyHeaders: "kept" });
    expect(answer).not.toHaveProperty("note");
    const [draft, ...others] = drafts(standIn);
    if (!draft) throw new Error("no draft was saved");
    expect(others).toEqual([]);
    expect(draft).toMatchObject({ folder: "drafts", isDraft: true });
    expect(draft.from.emailAddress.address).toBe("alex@contoso.example");
    expect(draft.body).toEqual({ contentType: "html", content: QUOTED });
    expect(header(sourceOf(draft), "In-Reply-To")).toBe(ORIGINAL);
    expect(header(sourceOf(draft), "References")).toBe(ORIGINAL);
    expect(standIn.shared.messages.filter((each) => each.isDraft)).toHaveLength(1);
    expect(standIn.forbiddenGraphRequests).toEqual([]);
  });

  it("lists the earlier messages in order and the one it answers last, once", async () => {
    const { standIn, run } = await world();
    for (const references of [
      [FIRST, SECOND],
      [FIRST, SECOND, ORIGINAL],
    ]) {
      const answer = await run("create_draft", reply({ references }));
      expect(answer.replyHeaders).toBe("kept");
      expect(header(sourceOf(drafts(standIn)[0] as never), "References")).toBe(
        `${FIRST} ${SECOND} ${ORIGINAL}`,
      );
    }
  });

  it("refuses anything but whole message ids before a request leaves", async () => {
    const { standIn, run } = await world();
    const before = standIn.graphRequests.length;
    for (const bad of [
      `${ORIGINAL}\r\nBcc: eve@evil.example`,
      `${ORIGINAL}\n`,
      `${ORIGINAL}\r`,
      ` ${ORIGINAL}`,
      `${ORIGINAL} ${FIRST}`,
      `${ORIGINAL}${FIRST}`,
      "<a@b.example\u0000>",
      "<a@b.example\u2028>",
      "<é@b.example>",
      "a@b.example",
      "<>",
      "",
      `<${"a".repeat(899)}>`,
    ]) {
      const name = JSON.stringify(bad.slice(0, 80));
      await expect(run("create_draft", reply({ in_reply_to: bad })), name).rejects.toBeInstanceOf(
        OutlookInvalidInputError,
      );
      await expect(
        run("create_draft", reply({ references: [FIRST, bad] })),
        name,
      ).rejects.toBeInstanceOf(OutlookInvalidInputError);
    }
    await expect(
      run("create_draft", reply({ in_reply_to: undefined, references: [FIRST] })),
    ).rejects.toThrow("references needs in_reply_to");
    expect(standIn.graphRequests.length).toBe(before);
  });

  it.each([
    ["In-Reply-To", "String 0x1042"],
    ["References", "String 0x1039"],
  ])("says the link was dropped when Outlook keeps no %s", async (_name, property) => {
    const { standIn, run } = await world();
    standIn.faults.dropDraftProperty = property;
    const answer = await run("create_draft", reply());
    expect(answer).toMatchObject({
      id: drafts(standIn)[0]?.id,
      replyHeaders: "dropped",
      note: expect.stringContaining("loose new mail"),
    });
  });

  // A 401 left to the caller would renew the sign-in and save the draft again.
  it.each([401, 404, 503])(
    "still answers the saved draft when reading it back answers %i",
    async (status) => {
      const { standIn, run } = await world();
      standIn.faults.failSourceStatus = status;
      const answer = await run("create_draft", reply());
      expect(answer).toMatchObject({ id: drafts(standIn)[0]?.id, replyHeaders: "unchecked" });
      expect(drafts(standIn)).toHaveLength(1);
    },
  );

  it("sends a draft that answers nothing exactly as before, in one request", async () => {
    const { standIn, run } = await world();
    const before = standIn.graphRequests.length;
    const answer = await run("create_draft", {
      subject: "Offer",
      body: "Attached soon.",
      to: ["riley@fabrikam.example"],
    });
    expect(Object.keys(answer)).toEqual(["id", "subject", "isDraft", "to", "cc", "webLink"]);
    expect(
      standIn.graphRequests.slice(before).map(({ method, url, body }) => ({ method, url, body })),
    ).toEqual([
      {
        method: "POST",
        url: "/v1.0/me/messages",
        body: {
          subject: "Offer",
          body: { contentType: "Text", content: "Attached soon." },
          toRecipients: [{ emailAddress: { address: "riley@fabrikam.example" } }],
          ccRecipients: [],
          bccRecipients: [],
        },
      },
    ]);
  });
});
