/**
 * Team chat (Phase 7). Shapes of docs/reference/api.md §4.7 (REST) and §5d
 * (Socket.IO).
 */

/**
 * public: every workspace member. private: a group of picked members.
 * dm: a conversation between two members. Private groups and direct messages
 * are visible to their members only.
 */
export type ChatChannelType = "public" | "private" | "dm";

export interface ChatChannel {
  _id: string;
  workspaceId: string;
  /** For a direct message: `dm-<id>-<id>` (shown as the other person's name). */
  name: string;
  description: string;
  /** For a private group: its admin. */
  createdBy: string;
  isDefault: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  type: ChatChannelType;
  /** Private groups and direct messages only. */
  memberIds?: string[];
  /** In the channel list: messages from others since the user last read it. */
  unreadCount?: number;
}

/** `channel:activity`: a message was posted in a channel the user can see. */
export interface ChatActivity {
  workspaceId: string;
  channelId: string;
  messageId: string;
  authorId: string;
  createdAt: string;
}

export interface ChatReaction {
  emoji: string;
  userIds: string[];
}

export interface ChatMessage {
  _id: string;
  workspaceId: string;
  channelId: string;
  authorId: string;
  body: string;
  clientMessageId: string;
  reactions: ChatReaction[];
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatPageMeta {
  limit: number;
  nextCursor: string | null;
  hasMore: boolean;
}

export interface ChatMessagePage {
  data: ChatMessage[];
  meta: ChatPageMeta;
}

/** `reaction:updated` payload. */
export interface ChatReactionUpdate {
  _id: string;
  channelId: string;
  reactions: ChatReaction[];
}

/** Acknowledgement of a client → server socket event. */
export type ChatAck<T = unknown> = { ok: true; data?: T } | { ok: false; status: number; error: string };

/** Where the live connection stands, as shown in the page header. */
export type ChatConnectionState = "connecting" | "live" | "reconnecting" | "offline";
