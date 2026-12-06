import type { Request, Response } from "express";
import { asyncHandler } from "../../../../packages/shared/errors/asyncHandler";
import { callerOf } from "../middlewares/workspace.middleware";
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

export const sendMessageHandler = asyncHandler(async (req: Request, res: Response) => {
  const { message, replayed } = await sendMessage(callerOf(res), String(req.params.channelId), req.body);
  res.status(replayed ? 200 : 201).json({ success: true, data: message, replayed });
});

export const editMessageHandler = asyncHandler(async (req: Request, res: Response) => {
  const message = await editMessage(callerOf(res), String(req.params.messageId), req.body.body);
  res.status(200).json({ success: true, data: message });
});

export const deleteMessageHandler = asyncHandler(async (req: Request, res: Response) => {
  await deleteMessage(callerOf(res), String(req.params.messageId));
  res.status(204).end();
});

export const toggleReactionHandler = asyncHandler(async (req: Request, res: Response) => {
  const message = await toggleReaction(callerOf(res), String(req.params.messageId), req.body.emoji);
  res.status(200).json({ success: true, data: { _id: message._id, reactions: message.reactions } });
});
