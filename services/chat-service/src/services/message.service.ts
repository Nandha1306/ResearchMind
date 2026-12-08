import { getWorkspaceMemberIds } from "../../../../packages/shared/auth/workspace-membership";
import { AppError } from "../../../../packages/shared/errors/AppError";
import {
  afterCursor,
  decodeCursor,
  pageSort,
  parseListPage,
  toPage,
} from "../../../../packages/shared/http/list-page";
import {
  AGENT_CLIENT_MESSAGE_PREFIX,
  extractMentionIds,
  MAX_REACTIONS_PER_MESSAGE,
  MESSAGE_PAGE_DEFAULT,
  MESSAGE_PAGE_MAX,
  type SendMessageInput,
} from "../../../../packages/validation/schemas/chat.schema";
import { Message } from "../models/Message";
import type { ChatCaller } from "../middlewares/workspace.middleware";
import {
  getChannelOr404,
  getVisibleChannelOr404,
  isMembersOnly,
  isVisibleTo,
  type StoredChannel,
} from "./channel.service";

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const isDuplicateKey = (error: unknown) => (error as { code?: number })?.code === 11000;

const ARCHIVED_MESSAGE = "This channel is archived";

/**
 * A channel's messages.
 *
 * - Default: newest first, `limit` (50, max 100) per page; `cursor` pages
 *   further back (meta.nextCursor), like every other list endpoint.
 * - `after=<cursor>`: messages NEWER than that point, oldest first, used to
 *   catch up after a reconnect; meta.nextCursor continues the catch-up.
 *   The cursor of any message is `encodeCursor(createdAt, _id)`; a client
 *   builds it from the newest message it has, or uses a previous nextCursor.
 */
export const listMessages = async (caller: ChatCaller, channelId: string, query: Record<string, unknown>) => {
  const channel = await getVisibleChannelOr404(caller, channelId);
  const page = parseListPage(query, { defaultLimit: MESSAGE_PAGE_DEFAULT, maxLimit: MESSAGE_PAGE_MAX });

  const rawAfter = query.after;
  if (rawAfter !== undefined && rawAfter !== "") {
    if (page.cursor) throw new AppError("Use either cursor or after, not both", 400);
    const after = decodeCursor(String(rawAfter));
    const rows = await Message.find({ $and: [{ channelId: channel._id }, afterCursor(after, 1)] })
      .sort(pageSort(1))
      .limit(page.limit + 1)
      .lean();
    return toPage(rows, page.limit);
  }

  const rows = await Message.find({ $and: [{ channelId: channel._id }, afterCursor(page.cursor, -1)] })
    .sort(pageSort(-1))
    .limit(page.limit + 1)
    .lean();
  return toPage(rows, page.limit);
};

/**
 * Who a body really mentions: the `<@userId>` tokens of people who can see the
 * channel, not the author. In a private group or direct message that is its
 * members; in a public channel the workspace's members (asked from
 * workspace-service only when the body has a mention). Anyone else is not
 * notified, and learns nothing about the channel; the token just stays text.
 */
const resolveMentions = async (
  caller: ChatCaller,
  channel: StoredChannel,
  body: string,
  authHeader: string | undefined
): Promise<string[]> => {
  const ids = extractMentionIds(body).filter((id) => id !== caller.userId);
  if (ids.length === 0) return [];
  const audience = isMembersOnly(channel)
    ? new Set(channel.memberIds ?? [])
    : new Set(await getWorkspaceMemberIds(caller.workspaceId, authHeader));
  return ids.filter((id) => audience.has(id));
};

/**
 * Post a message. Retrying with the same clientMessageId returns the message
 * that was already stored (`replayed: true`) instead of posting it twice.
 */
export const sendMessage = async (
  caller: ChatCaller,
  channelId: string,
  input: SendMessageInput,
  authHeader?: string
) => {
  const channel = await getVisibleChannelOr404(caller, channelId);
  if (channel.archivedAt) throw new AppError(ARCHIVED_MESSAGE, 409);
  const mentionIds = await resolveMentions(caller, channel, input.body, authHeader);

  try {
    const message = await Message.create({
      workspaceId: caller.workspaceId,
      channelId: channel._id,
      authorId: caller.userId,
      body: input.body,
      clientMessageId: input.clientMessageId,
      mentionIds,
      ...(input.clientMessageId.startsWith(AGENT_CLIENT_MESSAGE_PREFIX) ? { via: "agent" as const } : {}),
    });
    return { message: message.toObject(), replayed: false, channel };
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const existing = await Message.findOne({
      authorId: caller.userId,
      clientMessageId: input.clientMessageId,
    }).lean();
    if (!existing || String(existing.channelId) !== String(channel._id) || existing.workspaceId !== caller.workspaceId) {
      throw new AppError("clientMessageId was already used for another message", 409);
    }
    return { message: existing, replayed: true, channel };
  }
};

/**
 * A message in a channel the caller may see, with that channel, or 404: a
 * message of someone else's private group or direct conversation is "not
 * found", like a message of another workspace.
 */
const getMessageOr404 = async (caller: ChatCaller, messageId: string) => {
  if (!OBJECT_ID.test(messageId)) throw new AppError("Message not found", 404);
  const message = await Message.findOne({ _id: messageId, workspaceId: caller.workspaceId }).lean();
  if (!message) throw new AppError("Message not found", 404);
  const channel = await getChannelOr404(caller.workspaceId, String(message.channelId)).catch(() => null);
  if (!channel || !isVisibleTo(channel, caller.userId)) throw new AppError("Message not found", 404);
  return { message, channel };
};

/**
 * Edit: the author only, while the message exists and the channel is open.
 * Mentions are worked out again; `addedMentionIds` are the people the edit
 * newly mentions (they are told; people already mentioned are not told again).
 */
export const editMessage = async (caller: ChatCaller, messageId: string, body: string, authHeader?: string) => {
  const { message, channel } = await getMessageOr404(caller, messageId);
  if (message.authorId !== caller.userId) throw new AppError("You can only edit your own messages", 403);
  if (message.deletedAt) throw new AppError("This message was deleted", 409);
  if (channel.archivedAt) throw new AppError(ARCHIVED_MESSAGE, 409);
  const mentionIds = await resolveMentions(caller, channel, body, authHeader);

  const updated = await Message.findOneAndUpdate(
    { _id: message._id, workspaceId: caller.workspaceId, deletedAt: null },
    { $set: { body, mentionIds, editedAt: new Date() } },
    { returnDocument: "after", runValidators: true, lean: true }
  );
  if (!updated) throw new AppError("This message was deleted", 409);
  const before = new Set(message.mentionIds ?? []);
  return { message: updated, channel, addedMentionIds: mentionIds.filter((id) => !before.has(id)) };
};

/**
 * Delete: the author; in a public channel also the workspace owner, in a
 * private group also its admin (moderation); in a direct message only the
 * author. The text, and the reactions, are really removed; repeating the call
 * is harmless. `changed` is false when it was already deleted (nothing to push).
 */
export const deleteMessage = async (caller: ChatCaller, messageId: string) => {
  const { message, channel } = await getMessageOr404(caller, messageId);
  const type = channel.type ?? "public";
  const moderator = type === "public" ? caller.isOwner : type === "private" ? channel.createdBy === caller.userId : false;
  if (message.authorId !== caller.userId && !moderator) {
    throw new AppError("You can only delete your own messages", 403);
  }
  if (message.deletedAt) return { message, changed: false, channel };
  const deleted = await Message.findOneAndUpdate(
    { _id: message._id, workspaceId: caller.workspaceId, deletedAt: null },
    { $set: { body: "", reactions: [], mentionIds: [], deletedAt: new Date() } },
    { returnDocument: "after", lean: true }
  );
  // null: a concurrent delete got there first.
  return deleted ? { message: deleted, changed: true, channel } : { message, changed: false, channel };
};

/**
 * Toggle the caller's reaction: add it, or remove it if it is already there.
 * Each step is one atomic update guarded by a condition, so concurrent
 * reactions never lose each other; a step whose condition no longer holds
 * (someone else changed the message) is retried a few times.
 */
export const toggleReaction = async (caller: ChatCaller, messageId: string, emoji: string) => {
  const { message, channel } = await getMessageOr404(caller, messageId);
  if (message.deletedAt) throw new AppError("This message was deleted", 409);
  if (channel.archivedAt) throw new AppError(ARCHIVED_MESSAGE, 409);

  const base = { _id: message._id, workspaceId: caller.workspaceId, deletedAt: null };
  const user = caller.userId;

  let done = false;
  for (let attempt = 0; attempt < 4 && !done; attempt += 1) {
    // 1. Already reacted with this emoji: remove it (and drop the emptied entry).
    const removed = await Message.updateOne(
      { ...base, reactions: { $elemMatch: { emoji, userIds: user } } },
      { $pull: { "reactions.$.userIds": user } }
    );
    if (removed.modifiedCount) {
      await Message.updateOne({ _id: message._id }, { $pull: { reactions: { userIds: { $size: 0 } } } });
      done = true;
      continue;
    }
    // 2. Others reacted with this emoji: join them.
    const joined = await Message.updateOne(
      { ...base, reactions: { $elemMatch: { emoji, userIds: { $ne: user } } } },
      { $addToSet: { "reactions.$.userIds": user } }
    );
    if (joined.modifiedCount) {
      done = true;
      continue;
    }
    // 3. New emoji on this message, while there is room.
    const added = await Message.updateOne(
      { ...base, "reactions.emoji": { $ne: emoji }, [`reactions.${MAX_REACTIONS_PER_MESSAGE - 1}`]: { $exists: false } },
      { $push: { reactions: { emoji, userIds: [user] } } }
    );
    if (added.modifiedCount) {
      done = true;
      continue;
    }

    const current = await Message.findOne(base, { reactions: 1 }).lean();
    if (!current) throw new AppError("This message was deleted", 409);
    const hasEmoji = current.reactions.some((reaction) => reaction.emoji === emoji);
    if (!hasEmoji && current.reactions.length >= MAX_REACTIONS_PER_MESSAGE) {
      throw new AppError(`A message can have at most ${MAX_REACTIONS_PER_MESSAGE} different reactions`, 409);
    }
    // Otherwise the message changed between our steps: try again.
  }
  if (!done) throw new AppError("The message changed while reacting. Please try again.", 409);

  const after = await Message.findOne({ _id: message._id, workspaceId: caller.workspaceId }).lean();
  if (!after) throw new AppError("Message not found", 404);
  return after;
};
