import { Types } from "mongoose";
import { getWorkspaceMemberIds } from "../../../../packages/shared/auth/workspace-membership";
import { AppError } from "../../../../packages/shared/errors/AppError";
import {
  DEFAULT_CHANNEL_NAME,
  DM_NAME_PREFIX,
  MAX_CHANNELS_PER_WORKSPACE,
  MAX_GROUP_MEMBERS,
  type ChannelType,
  type CreateChannelInput,
  type UpdateChannelInput,
} from "../../../../packages/validation/schemas/chat.schema";
import { Channel } from "../models/Channel";
import { ChannelRead } from "../models/ChannelRead";
import { Message } from "../models/Message";
import type { ChatCaller } from "../middlewares/workspace.middleware";

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const isDuplicateKey = (error: unknown) => (error as { code?: number })?.code === 11000;

export const DEFAULT_CHANNEL_DESCRIPTION = "Workspace-wide conversation";

/** Direct messages are listed with the channels; this bounds the list for very large workspaces. */
const MAX_LISTED_CHANNELS = 500;

/** A channel as stored (lean). Channels from before PR 4 have no `type`. */
export interface StoredChannel {
  _id: Types.ObjectId;
  workspaceId: string;
  name: string;
  description?: string;
  createdBy: string;
  isDefault?: boolean;
  archivedAt?: Date | null;
  type?: ChannelType | null;
  memberIds?: string[] | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export const channelTypeOf = (channel: Pick<StoredChannel, "type">): ChannelType => channel.type ?? "public";

/** Private groups and direct messages: only their members see them. */
export const isMembersOnly = (channel: Pick<StoredChannel, "type">) => channelTypeOf(channel) !== "public";

export const isVisibleTo = (channel: Pick<StoredChannel, "type" | "memberIds">, userId: string) =>
  !isMembersOnly(channel) || (channel.memberIds ?? []).includes(userId);

/** Mongo filter: the channels of the caller's workspace that the caller may see. */
export const visibleFilter = (workspaceId: string, userId: string) => ({
  workspaceId,
  $or: [{ type: { $nin: ["private", "dm"] as ChannelType[] } }, { memberIds: userId }],
});

/** The client's view: `type` always set; `memberIds` only for private groups and direct messages. */
export const toClientChannel = <T extends StoredChannel>(
  channel: T,
  extra: { unreadCount?: number; mentionCount?: number } = {}
) => {
  const type = channelTypeOf(channel);
  const { memberIds, ...rest } = channel;
  return {
    ...rest,
    type,
    ...(type === "public" ? {} : { memberIds: memberIds ?? [] }),
    ...extra,
  };
};

/** `dm-<id>-<id>`, ids sorted: the same name whoever opens the conversation. */
export const directMessageName = (a: string, b: string) => `${DM_NAME_PREFIX}${[a, b].map((id) => id.toLowerCase()).sort().join("-")}`;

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
          type: "public",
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

/** Start (or keep) read markers at `at` for these people in this channel. */
const startReadMarkers = async (workspaceId: string, rawChannelId: unknown, userIds: string[], at = new Date()) => {
  if (userIds.length === 0) return;
  const channelId = new Types.ObjectId(String(rawChannelId));
  await ChannelRead.bulkWrite(
    userIds.map((userId) => ({
      updateOne: {
        filter: { channelId, userId },
        update: { $setOnInsert: { workspaceId, channelId, userId, lastReadAt: at } },
        upsert: true,
      },
    })),
    { ordered: false }
  ).catch((error) => {
    // Two first loads racing: one insert wins, which is all that is needed.
    if (!isDuplicateKey(error)) throw error;
  });
};

/**
 * Unread messages per channel for one user: written by someone else after
 * the user's read marker, not deleted. One aggregation for the whole list.
 */
const unreadCounts = async (
  userId: string,
  markers: Map<string, Date>
): Promise<Map<string, { unread: number; mentions: number }>> => {
  if (markers.size === 0) return new Map();
  const rows: Array<{ _id: Types.ObjectId; count: number; mentions: number }> = await Message.aggregate([
    {
      $match: {
        $or: [...markers].map(([channelId, lastReadAt]) => ({
          channelId: new Types.ObjectId(channelId),
          createdAt: { $gt: lastReadAt },
        })),
        authorId: { $ne: userId },
        deletedAt: null,
      },
    },
    {
      $group: {
        _id: "$channelId",
        count: { $sum: 1 },
        // Messages from before PR 5 have no mentionIds.
        mentions: { $sum: { $cond: [{ $in: [userId, { $ifNull: ["$mentionIds", []] }] }, 1, 0] } },
      },
    },
  ]);
  return new Map(rows.map((row) => [String(row._id), { unread: row.count, mentions: row.mentions }]));
};

/**
 * The channels the caller can see (#general first, then by name), each with
 * its `unreadCount` and `mentionCount` (unread messages that mention the
 * caller). Public channels seen for the first time start as read.
 */
export const listChannels = async (caller: ChatCaller) => {
  await ensureDefaultChannel(caller.workspaceId, caller.userId);
  const channels = (await Channel.find(visibleFilter(caller.workspaceId, caller.userId))
    .sort({ isDefault: -1, name: 1 })
    .limit(MAX_LISTED_CHANNELS)
    .lean()) as StoredChannel[];

  const ids = channels.map((c) => c._id);
  const existing = await ChannelRead.find({ userId: caller.userId, channelId: { $in: ids } }, { channelId: 1, lastReadAt: 1 }).lean();
  const markers = new Map(existing.map((m) => [String(m.channelId), m.lastReadAt as Date]));

  const now = new Date();
  const missing = channels.filter((c) => !markers.has(String(c._id)));
  await Promise.all(missing.map((c) => startReadMarkers(caller.workspaceId, c._id, [caller.userId], now)));
  for (const c of missing) markers.set(String(c._id), now);

  const counts = await unreadCounts(caller.userId, markers);
  return channels.map((c) => {
    const count = counts.get(String(c._id));
    return toClientChannel(c, { unreadCount: count?.unread ?? 0, mentionCount: count?.mentions ?? 0 });
  });
};

/** Every given id must belong to a member of the workspace (checked with the caller's token). */
const assertWorkspaceMembers = async (caller: ChatCaller, authHeader: string | undefined, userIds: string[]) => {
  if (userIds.length === 0) return;
  const members = new Set(await getWorkspaceMemberIds(caller.workspaceId, authHeader));
  const outsiders = userIds.filter((id) => !members.has(id));
  if (outsiders.length > 0) {
    throw new AppError(
      outsiders.length === 1 ? "That person is not a member of this workspace" : "Some of these people are not members of this workspace",
      400
    );
  }
};

export const createChannel = async (caller: ChatCaller, input: CreateChannelInput, authHeader?: string) => {
  // #general always exists first, so nobody can take its name.
  await ensureDefaultChannel(caller.workspaceId, caller.userId);

  // Direct messages do not count: there is one per pair of members.
  const count = await Channel.countDocuments({ workspaceId: caller.workspaceId, type: { $ne: "dm" } });
  if (count >= MAX_CHANNELS_PER_WORKSPACE) {
    throw new AppError(`A workspace can have at most ${MAX_CHANNELS_PER_WORKSPACE} channels`, 409);
  }

  const type = input.type ?? "public";
  let memberIds: string[] | undefined;
  if (type === "private") {
    memberIds = [caller.userId, ...(input.memberIds ?? []).filter((id) => id !== caller.userId)];
    if (memberIds.length > MAX_GROUP_MEMBERS) {
      throw new AppError(`A private channel can have at most ${MAX_GROUP_MEMBERS} members`, 400);
    }
    await assertWorkspaceMembers(caller, authHeader, memberIds.slice(1));
  }

  try {
    const channel = await Channel.create({
      workspaceId: caller.workspaceId,
      name: input.name,
      description: input.description ?? "",
      createdBy: caller.userId,
      type,
      ...(memberIds ? { memberIds } : {}),
    });
    if (memberIds) await startReadMarkers(caller.workspaceId, channel._id, memberIds);
    return toClientChannel(channel.toObject() as StoredChannel);
  } catch (error) {
    if (isDuplicateKey(error)) throw new AppError(`A channel named "${input.name}" already exists`, 409);
    throw error;
  }
};

/**
 * The direct conversation between the caller and `userId`, created on first
 * use. The unique name index makes two people opening it at the same moment
 * end up in the same conversation.
 */
export const openDirectMessage = async (caller: ChatCaller, userId: string, authHeader?: string) => {
  const other = userId.toLowerCase();
  if (other === caller.userId.toLowerCase()) throw new AppError("You cannot start a direct message with yourself", 400);
  await assertWorkspaceMembers(caller, authHeader, [other]);

  const name = directMessageName(caller.userId, other);
  const find = () => Channel.findOne({ workspaceId: caller.workspaceId, name }).lean() as Promise<StoredChannel | null>;
  const found = await find();
  if (found) {
    if (channelTypeOf(found) !== "dm") throw new AppError("This conversation cannot be opened", 409);
    return { channel: toClientChannel(found), created: false };
  }

  const memberIds = [caller.userId.toLowerCase(), other].sort();
  try {
    const channel = await Channel.create({
      workspaceId: caller.workspaceId,
      name,
      description: "",
      createdBy: caller.userId,
      type: "dm",
      memberIds,
    });
    await startReadMarkers(caller.workspaceId, channel._id, memberIds);
    return { channel: toClientChannel(channel.toObject() as StoredChannel), created: true };
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const winner = await find();
    if (!winner || channelTypeOf(winner) !== "dm") throw error;
    return { channel: toClientChannel(winner), created: false };
  }
};

/** A channel of the caller's workspace, or 404 (also for ids of other workspaces). */
export const getChannelOr404 = async (workspaceId: string, channelId: string) => {
  if (!OBJECT_ID.test(channelId)) throw new AppError("Channel not found", 404);
  const channel = (await Channel.findOne({ _id: channelId, workspaceId }).lean()) as StoredChannel | null;
  if (!channel) throw new AppError("Channel not found", 404);
  return channel;
};

/**
 * A channel the caller may see, or 404: private groups and direct messages
 * of others are not found (not 403), so their existence is not revealed.
 */
export const getVisibleChannelOr404 = async (caller: ChatCaller, channelId: string) => {
  const channel = await getChannelOr404(caller.workspaceId, channelId);
  if (!isVisibleTo(channel, caller.userId)) throw new AppError("Channel not found", 404);
  return channel;
};

/**
 * Rename, describe or archive. Public channels: the creator or the workspace
 * owner. Private groups: their creator (the group's admin). Direct messages:
 * never.
 */
export const updateChannel = async (caller: ChatCaller, channelId: string, input: UpdateChannelInput) => {
  const channel = await getVisibleChannelOr404(caller, channelId);
  const type = channelTypeOf(channel);
  if (type === "dm") throw new AppError("Direct messages cannot be renamed or archived", 409);
  const allowed = channel.createdBy === caller.userId || (type === "public" && caller.isOwner);
  if (!allowed) {
    throw new AppError(
      type === "private"
        ? "Only the group's admin can change it"
        : "Only the channel's creator or the workspace owner can change it",
      403
    );
  }
  if (channel.isDefault && (input.archived === true || (input.name && input.name !== channel.name))) {
    throw new AppError(`#${DEFAULT_CHANNEL_NAME} cannot be renamed or archived`, 409);
  }

  const set: Record<string, unknown> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.description !== undefined) set.description = input.description;
  if (input.archived !== undefined) set.archivedAt = input.archived ? channel.archivedAt ?? new Date() : null;

  try {
    const updated = (await Channel.findOneAndUpdate(
      { _id: channelId, workspaceId: caller.workspaceId },
      { $set: set },
      { returnDocument: "after", runValidators: true, lean: true }
    )) as StoredChannel | null;
    if (!updated) throw new AppError("Channel not found", 404);
    return toClientChannel(updated);
  } catch (error) {
    if (isDuplicateKey(error)) throw new AppError(`A channel named "${input.name}" already exists`, 409);
    throw error;
  }
};

const assertPrivateGroup = (channel: StoredChannel) => {
  if (channelTypeOf(channel) !== "private") throw new AppError("Only private channels have a member list", 409);
};

/** Add people to a private group: any member of the group may; they must be workspace members. */
export const addMembers = async (caller: ChatCaller, channelId: string, userIds: string[], authHeader?: string) => {
  const channel = await getVisibleChannelOr404(caller, channelId);
  assertPrivateGroup(channel);
  if (channel.archivedAt) throw new AppError("This channel is archived", 409);

  const current = new Set(channel.memberIds ?? []);
  const added = [...new Set(userIds.map((id) => id.toLowerCase()))].filter((id) => !current.has(id));
  if (added.length === 0) return { channel: toClientChannel(channel), added };
  if (current.size + added.length > MAX_GROUP_MEMBERS) {
    throw new AppError(`A private channel can have at most ${MAX_GROUP_MEMBERS} members`, 409);
  }
  await assertWorkspaceMembers(caller, authHeader, added);

  const updated = (await Channel.findOneAndUpdate(
    { _id: channel._id, workspaceId: caller.workspaceId, type: "private" },
    { $addToSet: { memberIds: { $each: added } } },
    { returnDocument: "after", lean: true }
  )) as StoredChannel | null;
  if (!updated) throw new AppError("Channel not found", 404);
  await startReadMarkers(caller.workspaceId, channel._id, added);
  return { channel: toClientChannel(updated), added };
};

/**
 * Take one person out of a private group, then keep the group usable: when
 * its admin (creator) leaves, the longest-standing member becomes admin; when
 * nobody is left, the group is archived.
 */
const pullMember = async (workspaceId: string, channelId: unknown, userId: string) => {
  const pulled = (await Channel.findOneAndUpdate(
    { _id: channelId, workspaceId, type: "private", memberIds: userId },
    { $pull: { memberIds: userId } },
    { returnDocument: "after", lean: true }
  )) as StoredChannel | null;
  if (!pulled) return null;

  const remaining = pulled.memberIds ?? [];
  if (pulled.createdBy !== userId) return pulled;
  const set = remaining.length > 0 ? { createdBy: remaining[0] } : { archivedAt: pulled.archivedAt ?? new Date() };
  const after = (await Channel.findOneAndUpdate(
    { _id: channelId, workspaceId, createdBy: userId },
    { $set: set },
    { returnDocument: "after", lean: true }
  )) as StoredChannel | null;
  return after ?? pulled;
};

/** Leave a private group (anyone), or remove someone from it (its admin only). */
export const removeMember = async (caller: ChatCaller, channelId: string, userId: string) => {
  const channel = await getVisibleChannelOr404(caller, channelId);
  assertPrivateGroup(channel);
  const target = userId.toLowerCase();
  if (target !== caller.userId && channel.createdBy !== caller.userId) {
    throw new AppError("Only the group's admin can remove other people", 403);
  }
  if (!(channel.memberIds ?? []).includes(target)) throw new AppError("That person is not in this channel", 404);

  const updated = await pullMember(caller.workspaceId, channel._id, target);
  if (!updated) throw new AppError("That person is not in this channel", 404);
  return { channel: toClientChannel(updated), removedUserId: target };
};

/** The caller has read the channel up to now (only ever moves forward). */
export const markRead = async (caller: ChatCaller, channelId: string) => {
  const channel = await getVisibleChannelOr404(caller, channelId);
  const now = new Date();
  await ChannelRead.updateOne(
    { channelId: channel._id, userId: caller.userId },
    { $max: { lastReadAt: now }, $setOnInsert: { workspaceId: caller.workspaceId } },
    { upsert: true }
  ).catch(async (error) => {
    if (!isDuplicateKey(error)) throw error;
    await ChannelRead.updateOne({ channelId: channel._id, userId: caller.userId }, { $max: { lastReadAt: now } });
  });
  return { channel: toClientChannel(channel), lastReadAt: now };
};

/**
 * A member left the workspace: take them out of its private groups (their
 * direct messages stay, so the other person keeps the history). Returns the
 * groups that changed.
 */
export const removeFromWorkspaceGroups = async (workspaceId: string, userId: string) => {
  const groups = (await Channel.find({ workspaceId, type: "private", memberIds: userId }, { _id: 1 }).lean()) as StoredChannel[];
  const changed = [];
  for (const group of groups) {
    const updated = await pullMember(workspaceId, group._id, userId);
    if (updated) changed.push(toClientChannel(updated));
  }
  return changed;
};
