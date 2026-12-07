import { z } from "zod";

/**
 * The Socket.IO protocol of chat-service (Phase 7). Documented in
 * docs/reference/api.md §5c. Writes are never made over the socket: the REST
 * routes save, then the server pushes these events.
 */

/** Socket.IO path, on chat-service and (proxied) on the gateway. */
export const SOCKET_PATH = "/socket.io";

/** Client -> server. Each takes a payload and an acknowledgement callback. */
export const CLIENT_EVENTS = {
  joinWorkspace: "workspace:join",
  joinChannel: "channel:join",
  leaveChannel: "channel:leave",
  typing: "typing",
} as const;

/** Server -> client. */
export const SERVER_EVENTS = {
  messageNew: "message:new",
  messageUpdated: "message:updated",
  messageDeleted: "message:deleted",
  reactionUpdated: "reaction:updated",
  channelCreated: "channel:created",
  channelUpdated: "channel:updated",
  typing: "typing",
  presence: "presence",
  /** Sent to the removed member's sockets; they leave the workspace's rooms. */
  workspaceRemoved: "workspace:removed",
  /** The access token expired: the server disconnects; reconnect with a fresh one. */
  sessionExpired: "session:expired",
  /** A message was posted in a channel the user can see (for unread badges); to the channel's audience. */
  channelActivity: "channel:activity",
  /** The user read a channel in another tab: clear its badge. To that user only. */
  channelRead: "channel:read",
  /** The user is no longer in a private group (left or removed). To that user only. */
  channelRemoved: "channel:removed",
  /** The user was mentioned (a new message, or an edit that added them). To that user only. */
  mentionNew: "mention:new",
} as const;

export const workspaceRoom = (workspaceId: string) => `workspace:${workspaceId}`;
export const channelRoom = (channelId: string) => `channel:${channelId}`;
/** Every socket of one user (all tabs, any workspace): events for that user only. */
export const userRoom = (userId: string) => `user:${userId}`;

const objectId = z.string().regex(/^[a-f0-9]{24}$/i);
export const joinWorkspacePayload = z.object({ workspaceId: objectId }).strict();
export const channelPayload = z.object({ channelId: objectId }).strict();

/** Limits. */
export const MAX_SOCKETS_PER_USER = 10;
export const MAX_SOCKET_PAYLOAD_BYTES = 16 * 1024;
/** A user's typing signal is passed on at most once per this many ms per socket. */
export const TYPING_THROTTLE_MS = 2_000;
/** Client events per socket per window; beyond that they are refused. */
export const SOCKET_EVENTS_PER_WINDOW = 30;
export const SOCKET_EVENT_WINDOW_MS = 10_000;
/** A socket that has not authenticated and joined the default namespace in time is closed. */
export const CONNECT_TIMEOUT_MS = 10_000;

/** Acknowledgement sent back for every client event. */
export type Ack =
  | { ok: true; data?: unknown }
  | { ok: false; status: number; error: string };
