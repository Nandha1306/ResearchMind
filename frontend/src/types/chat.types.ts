/**
 * Team chat (Phase 7). Shapes of docs/reference/api.md §4.7 (REST) and §5d
 * (Socket.IO).
 */

export interface ChatChannel {
  _id: string;
  workspaceId: string;
  name: string;
  description: string;
  createdBy: string;
  isDefault: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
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
