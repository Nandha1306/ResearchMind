import type { Request, Response } from "express";
import { asyncHandler } from "../../../../packages/shared/errors/asyncHandler";
import { callerOf } from "../middlewares/workspace.middleware";
import { SERVER_EVENTS } from "../realtime/events";
import { emitToWorkspace } from "../realtime/realtime";
import { createChannel, listChannels, updateChannel } from "../services/channel.service";

export const listChannelsHandler = asyncHandler(async (_req: Request, res: Response) => {
  const channels = await listChannels(callerOf(res));
  res.status(200).json({ success: true, data: channels });
});

export const createChannelHandler = asyncHandler(async (req: Request, res: Response) => {
  const caller = callerOf(res);
  const channel = await createChannel(caller, req.body);
  emitToWorkspace(caller.workspaceId, SERVER_EVENTS.channelCreated, { channel });
  res.status(201).json({ success: true, data: channel });
});

export const updateChannelHandler = asyncHandler(async (req: Request, res: Response) => {
  const caller = callerOf(res);
  const channel = await updateChannel(caller, String(req.params.channelId), req.body);
  emitToWorkspace(caller.workspaceId, SERVER_EVENTS.channelUpdated, { channel });
  res.status(200).json({ success: true, data: channel });
});
