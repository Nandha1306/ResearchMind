import type { Request, Response } from "express";
import { asyncHandler } from "../../../../packages/shared/errors/asyncHandler";
import { callerOf } from "../middlewares/workspace.middleware";
import { SERVER_EVENTS } from "../realtime/events";
import { emitToChannel, emitToChannelAudience, emitToUsers } from "../realtime/realtime";
import {
  deleteMessage,
  editMessage,
  listMessages,
  sendMessage,
  toggleReaction,
} from "../services/message.service";

export const listMessagesHandler = asyncHandler(async (req: Request, res: Response) => {
  const { data, meta } = await listMessages(
    callerOf(res),
    String(req.params.channelId),
    req.query as Record<string, unknown>
  );
  res.status(200).json({ success: true, data, meta });
});

/** What a mention notice says: where, by whom; never the text (the user opens the channel to read it). */
const mentionNotice = (message: { workspaceId: string; channelId: unknown; _id: unknown; authorId: string; createdAt?: unknown }) => ({
  workspaceId: message.workspaceId,
  channelId: message.channelId,
  messageId: message._id,
  authorId: message.authorId,
  createdAt: message.createdAt,
});

export const sendMessageHandler = asyncHandler(async (req: Request, res: Response) => {
  const { message, replayed, channel } = await sendMessage(
    callerOf(res),
    String(req.params.channelId),
    req.body,
    req.headers.authorization
  );
  // A replayed send was already pushed the first time.
  if (!replayed) {
    emitToChannel(message.channelId, SERVER_EVENTS.messageNew, { message });
    // Unread (and mention) badges for whoever can see the channel but does not have it open.
    emitToChannelAudience(channel, SERVER_EVENTS.channelActivity, {
      ...mentionNotice(message),
      mentionIds: message.mentionIds ?? [],
    });
    if (message.mentionIds?.length) emitToUsers(message.mentionIds, SERVER_EVENTS.mentionNew, mentionNotice(message));
  }
  res.status(replayed ? 200 : 201).json({ success: true, data: message, replayed });
});

export const editMessageHandler = asyncHandler(async (req: Request, res: Response) => {
  const { message, addedMentionIds } = await editMessage(
    callerOf(res),
    String(req.params.messageId),
    req.body.body,
    req.headers.authorization
  );
  emitToChannel(message.channelId, SERVER_EVENTS.messageUpdated, { message });
  if (addedMentionIds.length) emitToUsers(addedMentionIds, SERVER_EVENTS.mentionNew, mentionNotice(message));
  res.status(200).json({ success: true, data: message });
});

export const deleteMessageHandler = asyncHandler(async (req: Request, res: Response) => {
  const { message, changed } = await deleteMessage(callerOf(res), String(req.params.messageId));
  if (changed) emitToChannel(message.channelId, SERVER_EVENTS.messageDeleted, { message });
  res.status(204).end();
});

export const toggleReactionHandler = asyncHandler(async (req: Request, res: Response) => {
  const message = await toggleReaction(callerOf(res), String(req.params.messageId), req.body.emoji);
  emitToChannel(message.channelId, SERVER_EVENTS.reactionUpdated, {
    _id: message._id,
    channelId: message.channelId,
    reactions: message.reactions,
  });
  res.status(200).json({ success: true, data: { _id: message._id, reactions: message.reactions } });
});
