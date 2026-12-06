import type { Request, Response } from "express";
import { asyncHandler } from "../../../../packages/shared/errors/asyncHandler";
import { callerOf } from "../middlewares/workspace.middleware";
import { createChannel, listChannels, updateChannel } from "../services/channel.service";

export const listChannelsHandler = asyncHandler(async (_req: Request, res: Response) => {
  const channels = await listChannels(callerOf(res));
  res.status(200).json({ success: true, data: channels });
});

export const createChannelHandler = asyncHandler(async (req: Request, res: Response) => {
  const channel = await createChannel(callerOf(res), req.body);
  res.status(201).json({ success: true, data: channel });
});

export const updateChannelHandler = asyncHandler(async (req: Request, res: Response) => {
  const channel = await updateChannel(callerOf(res), String(req.params.channelId), req.body);
  res.status(200).json({ success: true, data: channel });
});
