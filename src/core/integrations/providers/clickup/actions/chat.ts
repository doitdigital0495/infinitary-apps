import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import { actionsOf, besides, type ClickUpAction, ClickUpRefusal, plainRead } from "../action";
import { asText, record } from "../facts";
import { channelPlace, cursor, flag, id, limit, messagePlace, moment, msOf, text } from "../fields";

const action = actionsOf("chat");
const reads = { effect: "reads" } as const;
const CHAT = "/v3/workspaces/{workspace}/chat";
// i18n-exempt: served to the model
const channelId = id("The channel's id, from list_channels.");
// i18n-exempt: served to the model
const messageId = id("The message's id.");
const format = z.enum(["text/md", "text/plain"]).describe("Markdown (the default) or plain text.");
const paged = { cursor: cursor.optional(), limit: limit.optional() } as const;
const person = z.union([z.string().regex(/^\d{1,20}$/), z.number().int().positive()]);

// i18n-exempt: served to the model
const said = {
  content: text("The message, in Markdown."),
  content_format: format.optional(),
  type: z
    .enum(["message", "post"])
    .describe("message unless you ask for a post, which has a title in post_data.")
    .optional(),
  assignee: person.transform(String).describe("The person it is assigned to.").optional(),
  group_assignee: z.string().min(1).max(100).optional(),
  followers: z.array(person.transform(String)).max(100).optional(),
  post_data: z.record(z.string(), z.json()).optional(),
} as const;

// i18n-exempt: served to the model
export const chatActions: readonly ClickUpAction[] = [
  action({
    ...reads,
    name: "list_channels",
    label: m.integrationsClickUpListChannels,
    description: "The chat channels and direct messages the token's person can see.",
    fields: {
      ...paged,
      channel_types: z
        .array(z.enum(["CHANNEL", "DM", "GROUP_DM"]))
        .min(1)
        .max(3)
        .optional(),
      is_follower: flag("Only those the person follows.").optional(),
      include_closed: flag("Also direct messages that were closed.").optional(),
      with_message_since: moment("Only those with a message since").optional(),
      description_format: format.optional(),
    },
    run: (input, call) =>
      call.read(`/v3/workspaces/${call.workspace}/chat/channels`, {
        ...besides(input, ["with_message_since"]),
        ...(input.with_message_since !== undefined
          ? { with_message_since: msOf(input.with_message_since) }
          : {}),
      }),
  }),
  action({
    ...reads,
    name: "get_channel",
    label: m.integrationsClickUpGetChannel,
    description: "One chat channel: its name, topic, type and where it sits.",
    fields: { channel_id: channelId, description_format: format.optional() },
    run: plainRead(`${CHAT}/channels/{channel_id}`),
  }),
  action({
    ...reads,
    name: "list_channel_members",
    label: m.integrationsClickUpListChannelMembers,
    description: "The people in a chat channel.",
    fields: { channel_id: channelId, ...paged },
    run: plainRead(`${CHAT}/channels/{channel_id}/members`),
  }),
  action({
    ...reads,
    name: "list_channel_messages",
    label: m.integrationsClickUpListChannelMessages,
    description: "A chat channel's messages, newest first, with their time in milliseconds.",
    fields: { channel_id: channelId, ...paged, content_format: format.optional() },
    run: plainRead(`${CHAT}/channels/{channel_id}/messages`),
  }),
  action({
    ...reads,
    name: "list_message_replies",
    label: m.integrationsClickUpListMessageReplies,
    description: "The replies under one chat message.",
    fields: { message_id: messageId, ...paged, content_format: format.optional() },
    run: plainRead(`${CHAT}/messages/{message_id}/replies`),
  }),
  action({
    effect: "sends",
    name: "send_channel_message",
    label: m.integrationsClickUpSendChannelMessage,
    description:
      "Post a message in a chat channel or direct message, as the person the token belongs to.",
    fields: { channel_id: channelId, ...said },
    scope: (input) => channelPlace(input.channel_id),
    run: (input, call) =>
      call.write(
        "POST",
        `/v3/workspaces/${call.workspace}/chat/channels/${input.channel_id}/messages`,
        { body: { type: "message", ...besides(input, ["channel_id"]) } },
      ),
  }),
  action({
    effect: "sends",
    name: "reply_to_channel_message",
    label: m.integrationsClickUpReplyToChannelMessage,
    description: "Reply under a chat message, as the person the token belongs to.",
    fields: {
      message_id: messageId,
      ...said,
      send_reply_to_channel: flag("true also shows the reply in the channel itself.").optional(),
    },
    scope: (input) => messagePlace(input.message_id),
    run: (input, call) =>
      call.write(
        "POST",
        `/v3/workspaces/${call.workspace}/chat/messages/${input.message_id}/replies`,
        { body: { type: "message", ...besides(input, ["message_id"]) } },
      ),
  }),
  action({
    effect: "changes",
    name: "open_direct_message",
    label: m.integrationsClickUpOpenDirectMessage,
    description:
      "Open the direct message with one person or a few, making it when there is none, and answer its channel. It sends no message.",
    fields: {
      user_ids: z.array(person.transform(String)).min(1).max(15).describe("The people's user ids."),
    },
    scope: (input) => {
      const people = [...input.user_ids].sort().join(", ");
      // i18n-exempt: served to the model
      return { key: `dm ${people}`, words: `direct messages with ${people}` };
    },
    run: (input, call) =>
      call.write("POST", `/v3/workspaces/${call.workspace}/chat/channels/direct_message`, {
        body: { user_ids: input.user_ids },
      }),
  }),
  action({
    effect: "changes",
    name: "react_to_message",
    label: m.integrationsClickUpReactToMessage,
    description: "Put an emoji under a chat message.",
    fields: {
      message_id: messageId,
      reaction: z.string().min(1).max(100).describe("The emoji's name, such as thumbsup."),
    },
    scope: (input) => messagePlace(input.message_id),
    run: (input, call) =>
      call.write(
        "POST",
        `/v3/workspaces/${call.workspace}/chat/messages/${input.message_id}/reactions`,
        { body: { reaction: input.reaction } },
      ),
  }),
  action({
    effect: "changes",
    name: "edit_chat_message",
    label: m.integrationsClickUpEditChatMessage,
    description:
      "Replace the whole text of a chat message the token's own person wrote; anyone else's is refused. The answer holds the words it had.",
    fields: {
      message_id: messageId,
      content: said.content,
      content_format: format.optional(),
    },
    scope: (input) => messagePlace(input.message_id),
    run: async (input, call) => {
      const path = `/v3/workspaces/${call.workspace}/chat/messages/${input.message_id}`;
      const answer = record(await call.read(path, { content_format: "text/md" }));
      const before = record(answer.data ?? answer);
      if (asText(before.user_id) !== call.user)
        throw new ClickUpRefusal(
          // i18n-exempt: refusal served to the model
          `Message ${input.message_id} was written by someone else, so it is not edited.`,
        );
      await call.write("PATCH", path, { body: besides(input, ["message_id"]) });
      return {
        message_id: input.message_id,
        edited: true,
        date: asText(before.date),
        previous_text: before.content ?? "",
      };
    },
  }),
];
