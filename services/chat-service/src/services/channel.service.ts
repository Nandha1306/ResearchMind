import { AppError } from "../../../../packages/shared/errors/AppError";
import {
  DEFAULT_CHANNEL_NAME,
  MAX_CHANNELS_PER_WORKSPACE,
  type CreateChannelInput,
  type UpdateChannelInput,
} from "../../../../packages/validation/schemas/chat.schema";
import { Channel } from "../models/Channel";
import type { ChatCaller } from "../middlewares/workspace.middleware";

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const isDuplicateKey = (error: unknown) => (error as { code?: number })?.code === 11000;

export const DEFAULT_CHANNEL_DESCRIPTION = "Workspace-wide conversation";

/**
 * The workspace's #general channel, created on first use. The partial unique
 * index on (workspaceId, isDefault) makes concurrent first calls safe: one
 * insert wins, the others read it.
 */
export const ensureDefaultChannel = async (workspaceId: string, userId: string) => {
  const existing = await Channel.findOne({ workspaceId, isDefault: true }).lean();
  if (existing) return existing;
  try {
    return await Channel.findOneAndUpdate(
      { workspaceId, isDefault: true },
      {
        $setOnInsert: {
          workspaceId,
          isDefault: true,
          name: DEFAULT_CHANNEL_NAME,
          description: DEFAULT_CHANNEL_DESCRIPTION,
          createdBy: userId,
        },
      },
      { upsert: true, returnDocument: "after", lean: true }
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const winner = await Channel.findOne({ workspaceId, isDefault: true }).lean();
    if (!winner) throw error;
    return winner;
  }
};

/** Every channel of the workspace (at most MAX_CHANNELS_PER_WORKSPACE): #general first, then by name. */
export const listChannels = async (caller: ChatCaller) => {
  await ensureDefaultChannel(caller.workspaceId, caller.userId);
  return Channel.find({ workspaceId: caller.workspaceId })
    .sort({ isDefault: -1, name: 1 })
    .limit(MAX_CHANNELS_PER_WORKSPACE)
    .lean();
};

export const createChannel = async (caller: ChatCaller, input: CreateChannelInput) => {
  // #general always exists first, so nobody can take its name.
  await ensureDefaultChannel(caller.workspaceId, caller.userId);

  const count = await Channel.countDocuments({ workspaceId: caller.workspaceId });
  if (count >= MAX_CHANNELS_PER_WORKSPACE) {
    throw new AppError(`A workspace can have at most ${MAX_CHANNELS_PER_WORKSPACE} channels`, 409);
  }
  try {
    const channel = await Channel.create({
      workspaceId: caller.workspaceId,
      name: input.name,
      description: input.description ?? "",
      createdBy: caller.userId,
    });
    return channel.toObject();
  } catch (error) {
    if (isDuplicateKey(error)) throw new AppError(`A channel named "${input.name}" already exists`, 409);
    throw error;
  }
};

/** A channel of the caller's workspace, or 404 (also for ids of other workspaces). */
export const getChannelOr404 = async (workspaceId: string, channelId: string) => {
  if (!OBJECT_ID.test(channelId)) throw new AppError("Channel not found", 404);
  const channel = await Channel.findOne({ _id: channelId, workspaceId }).lean();
  if (!channel) throw new AppError("Channel not found", 404);
  return channel;
};

/** Rename, describe or archive: the channel's creator or the workspace owner. */
export const updateChannel = async (caller: ChatCaller, channelId: string, input: UpdateChannelInput) => {
  const channel = await getChannelOr404(caller.workspaceId, channelId);
  if (channel.createdBy !== caller.userId && !caller.isOwner) {
    throw new AppError("Only the channel's creator or the workspace owner can change it", 403);
  }
  if (channel.isDefault && (input.archived === true || (input.name && input.name !== channel.name))) {
    throw new AppError(`#${DEFAULT_CHANNEL_NAME} cannot be renamed or archived`, 409);
  }

  const set: Record<string, unknown> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.description !== undefined) set.description = input.description;
  if (input.archived !== undefined) set.archivedAt = input.archived ? channel.archivedAt ?? new Date() : null;

  try {
    const updated = await Channel.findOneAndUpdate(
      { _id: channelId, workspaceId: caller.workspaceId },
      { $set: set },
      { returnDocument: "after", runValidators: true, lean: true }
    );
    if (!updated) throw new AppError("Channel not found", 404);
    return updated;
  } catch (error) {
    if (isDuplicateKey(error)) throw new AppError(`A channel named "${input.name}" already exists`, 409);
    throw error;
  }
};
