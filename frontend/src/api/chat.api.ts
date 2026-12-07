import axiosInstance from "./axios";
import type { ChatChannel, ChatMessage, ChatMessagePage, ChatReaction } from "../types/chat.types";

/*
 * Team chat REST client (Phase 7, docs/reference/api.md §4.7). Every write
 * goes through these routes; the socket only receives the changes.
 */

const base = (workspaceId: string) => `/chat/workspaces/${encodeURIComponent(workspaceId)}`;

/** Channels of a workspace: #general first, then by name; archived ones included. */
export const fetchChannels = async (workspaceId: string): Promise<ChatChannel[]> => {
  const response = await axiosInstance.get(`${base(workspaceId)}/channels`);
  return response.data.data ?? [];
};

export const createChannel = async (
  workspaceId: string,
  input: { name: string; description?: string; type?: "public" | "private"; memberIds?: string[] }
): Promise<ChatChannel> => {
  const response = await axiosInstance.post(`${base(workspaceId)}/channels`, input);
  return response.data.data;
};

export const updateChannel = async (
  workspaceId: string,
  channelId: string,
  input: { name?: string; description?: string; archived?: boolean }
): Promise<ChatChannel> => {
  const response = await axiosInstance.patch(`${base(workspaceId)}/channels/${encodeURIComponent(channelId)}`, input);
  return response.data.data;
};

/**
 * One page of a channel's messages. `cursor`: older messages, newest first.
 * `after`: messages newer than that cursor, oldest first (catching up after a
 * reconnect). Never both.
 */
export const fetchMessages = async (
  workspaceId: string,
  channelId: string,
  page: { cursor?: string | null; after?: string | null; limit?: number } = {}
): Promise<ChatMessagePage> => {
  const params: Record<string, string | number> = { limit: page.limit ?? 50 };
  if (page.cursor) params.cursor = page.cursor;
  if (page.after) params.after = page.after;
  const response = await axiosInstance.get(`${base(workspaceId)}/channels/${encodeURIComponent(channelId)}/messages`, {
    params,
  });
  return {
    data: response.data.data ?? [],
    meta: response.data.meta ?? { limit: params.limit as number, nextCursor: null, hasMore: false },
  };
};

/** Post a message. A retry with the same `clientMessageId` is answered with the first message. */
export const sendMessage = async (
  workspaceId: string,
  channelId: string,
  input: { body: string; clientMessageId: string }
): Promise<ChatMessage> => {
  const response = await axiosInstance.post(
    `${base(workspaceId)}/channels/${encodeURIComponent(channelId)}/messages`,
    input
  );
  return response.data.data;
};

export const editMessage = async (workspaceId: string, messageId: string, body: string): Promise<ChatMessage> => {
  const response = await axiosInstance.patch(`${base(workspaceId)}/messages/${encodeURIComponent(messageId)}`, { body });
  return response.data.data;
};

export const deleteMessage = async (workspaceId: string, messageId: string): Promise<void> => {
  await axiosInstance.delete(`${base(workspaceId)}/messages/${encodeURIComponent(messageId)}`);
};

/** Add the caller's reaction, or remove it if it is there. */
export const toggleReaction = async (
  workspaceId: string,
  messageId: string,
  emoji: string
): Promise<{ _id: string; reactions: ChatReaction[] }> => {
  const response = await axiosInstance.post(
    `${base(workspaceId)}/messages/${encodeURIComponent(messageId)}/reactions`,
    { emoji }
  );
  return response.data.data;
};

/** The direct conversation with another member, created on first use. */
export const openDirectMessage = async (workspaceId: string, userId: string): Promise<ChatChannel> => {
  const response = await axiosInstance.post(`${base(workspaceId)}/dms`, { userId });
  return response.data.data;
};

/** Add people to a private group (any member of the group may). */
export const addChannelMembers = async (workspaceId: string, channelId: string, userIds: string[]): Promise<ChatChannel> => {
  const response = await axiosInstance.post(`${base(workspaceId)}/channels/${encodeURIComponent(channelId)}/members`, {
    userIds,
  });
  return response.data.data;
};

/** Leave a private group, or (its admin) remove someone from it. */
export const removeChannelMember = async (workspaceId: string, channelId: string, userId: string): Promise<ChatChannel> => {
  const response = await axiosInstance.delete(
    `${base(workspaceId)}/channels/${encodeURIComponent(channelId)}/members/${encodeURIComponent(userId)}`
  );
  return response.data.data;
};

/** The user has read the channel up to now. */
export const markChannelRead = async (workspaceId: string, channelId: string): Promise<void> => {
  await axiosInstance.post(`${base(workspaceId)}/channels/${encodeURIComponent(channelId)}/read`, {});
};
