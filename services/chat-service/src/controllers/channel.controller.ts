import type { Request, Response } from "express";
import { asyncHandler } from "../../../../packages/shared/errors/asyncHandler";
import { callerOf } from "../middlewares/workspace.middleware";
import { SERVER_EVENTS } from "../realtime/events";
import { emitToChannelAudience, emitToUsers, removeUserFromChannel } from "../realtime/realtime";
import {
  addMembers,
  createChannel,
  listChannels,
  markRead,
  openDirectMessage,
  removeMember,
  updateChannel,
} from "../services/channel.service";

/*
 * Channel routes. After each change the channel is pushed to the people who
 * can see it: the whole workspace for a public channel, only the members of a
 * private group or direct message (emitToChannelAudience).
 */

export const listChannelsHandler = asyncHandler(async (_req: Request, res: Response) => {
  const channels = await listChannels(callerOf(res));
  res.status(200).json({ success: true, data: channels });
});

export const createChannelHandler = asyncHandler(async (req: Request, res: Response) => {
  const channel = await createChannel(callerOf(res), req.body, req.headers.authorization);
  emitToChannelAudience(channel, SERVER_EVENTS.channelCreated, { channel });
  res.status(201).json({ success: true, data: channel });
});

export const updateChannelHandler = asyncHandler(async (req: Request, res: Response) => {
  const channel = await updateChannel(callerOf(res), String(req.params.channelId), req.body);
  emitToChannelAudience(channel, SERVER_EVENTS.channelUpdated, { channel });
  res.status(200).json({ success: true, data: channel });
});

/** Open (or create) the direct conversation with another member. */
export const openDirectMessageHandler = asyncHandler(async (req: Request, res: Response) => {
  const { channel, created } = await openDirectMessage(callerOf(res), req.body.userId, req.headers.authorization);
  if (created) emitToChannelAudience(channel, SERVER_EVENTS.channelCreated, { channel });
  res.status(created ? 201 : 200).json({ success: true, data: channel, created });
});

export const addMembersHandler = asyncHandler(async (req: Request, res: Response) => {
  const { channel, added } = await addMembers(
    callerOf(res),
    String(req.params.channelId),
    req.body.userIds,
    req.headers.authorization
  );
  // Everyone in the group, the new members included, gets the new member list.
  if (added.length > 0) emitToChannelAudience(channel, SERVER_EVENTS.channelUpdated, { channel });
  res.status(200).json({ success: true, data: channel, added });
});

export const removeMemberHandler = asyncHandler(async (req: Request, res: Response) => {
  const caller = callerOf(res);
  const { channel, removedUserId } = await removeMember(caller, String(req.params.channelId), String(req.params.userId));
  emitToChannelAudience(channel, SERVER_EVENTS.channelUpdated, { channel });
  await removeUserFromChannel(caller.workspaceId, String(channel._id), removedUserId);
  res.status(200).json({ success: true, data: channel });
});

/** Mark the channel read; the user's other tabs clear the badge too. */
export const markReadHandler = asyncHandler(async (req: Request, res: Response) => {
  const caller = callerOf(res);
  const { channel, lastReadAt } = await markRead(caller, String(req.params.channelId));
  emitToUsers([caller.userId], SERVER_EVENTS.channelRead, {
    workspaceId: caller.workspaceId,
    channelId: channel._id,
    lastReadAt,
  });
  res.status(204).end();
});
