import type { Server as HttpServer } from "http";
import jwt from "jsonwebtoken";
import { Server, type Socket } from "socket.io";

import { verifyAccessToken } from "../../../../packages/shared/auth/access-token";
import { getWorkspaceAccess } from "../../../../packages/shared/auth/workspace-membership";
import { requireSecret } from "../../../../packages/shared/config/secrets";
import { AppError } from "../../../../packages/shared/errors/AppError";
import { Channel } from "../models/Channel";
import {
  CLIENT_EVENTS,
  CONNECT_TIMEOUT_MS,
  MAX_SOCKETS_PER_USER,
  MAX_SOCKET_PAYLOAD_BYTES,
  SERVER_EVENTS,
  SOCKET_EVENTS_PER_WINDOW,
  SOCKET_EVENT_WINDOW_MS,
  SOCKET_PATH,
  TYPING_THROTTLE_MS,
  channelPayload,
  channelRoom,
  joinWorkspacePayload,
  userRoom,
  workspaceRoom,
  type Ack,
} from "./events";
import { isMembersOnly, visibleFilter, type StoredChannel } from "../services/channel.service";
import { Presence } from "./presence";

/**
 * Live updates for chat (Phase 7, PR 2).
 *
 * The socket only RECEIVES: every write goes through the REST routes, which
 * save and then call emitToChannel / emitToWorkspace. Rules:
 *
 * - The access token is checked in the handshake (`auth: { token }`, or the
 *   Bearer header the gateway sets from the session cookie); no or a
 *   bad token: the connection is refused. When the token expires the server
 *   sends `session:expired` and disconnects; the client reconnects with a
 *   fresh token and catches up with `GET .../messages?after=`.
 * - A socket is in at most one workspace and one channel at a time. Joining
 *   checks membership live (workspace-service), like every REST route, and a
 *   channel is looked up WITH the joined workspace id.
 * - When the owner removes a member, workspace-service calls the internal
 *   route, and that user's sockets leave the workspace's rooms at once.
 * - Per socket: payloads up to 16 KB, 30 client events per 10 s, typing
 *   passed on at most every 2 s. Per user: at most 10 open sockets.
 */

interface SocketState {
  userId: string;
  token: string;
  workspaceId: string | null;
  channelId: string | null;
  /** Bumped by every join/leave, so a slower earlier join cannot win. */
  generation: number;
  lastTypingAt: number;
  windowStartedAt: number;
  windowEvents: number;
  /** Access-token expiry, ms since epoch. */
  expiresAt: number;
  expiryTimer?: NodeJS.Timeout;
}

type ChatSocket = Socket & { data: SocketState };

export type WorkspaceAccessCheck = (
  workspaceId: string,
  authHeader?: string
) => Promise<{ isMember: boolean; isOwner: boolean }>;

export interface RealtimeOptions {
  /** Injectable for tests; defaults to the live check with workspace-service. */
  checkAccess?: WorkspaceAccessCheck;
}

let io: Server | null = null;
let checkAccess: WorkspaceAccessCheck = getWorkspaceAccess;
let presence = new Presence();
let socketsPerUser = new Map<string, number>();

/** Longest delay setTimeout accepts. */
const MAX_TIMER_MS = 2_147_483_647;

const refuse = (status: number, error: string): Ack => ({ ok: false, status, error });

const toAck = (error: unknown): Ack => {
  if (error instanceof AppError) return refuse(error.statusCode, error.message);
  console.error(`[chat-service] socket event failed: ${(error as Error)?.message}`);
  return refuse(500, "Something went wrong. Please try again.");
};

/** Socket.IO acks are optional for the client; a missing one is a no-op. */
const ackOf = (candidate: unknown): ((ack: Ack) => void) =>
  typeof candidate === "function" ? (candidate as (ack: Ack) => void) : () => undefined;

/** Fixed-window limit on client events for one socket. */
const allowEvent = (socket: ChatSocket): boolean => {
  const now = Date.now();
  if (now - socket.data.windowStartedAt >= SOCKET_EVENT_WINDOW_MS) {
    socket.data.windowStartedAt = now;
    socket.data.windowEvents = 0;
  }
  socket.data.windowEvents += 1;
  return socket.data.windowEvents <= SOCKET_EVENTS_PER_WINDOW;
};

const leaveChannel = (socket: ChatSocket) => {
  if (!socket.data.channelId) return;
  socket.leave(channelRoom(socket.data.channelId));
  socket.data.channelId = null;
};

/** Leave the workspace (and its channel); tell the others if the user is now offline there. */
const leaveWorkspace = (socket: ChatSocket) => {
  const { workspaceId, userId } = socket.data;
  if (!workspaceId) return;
  leaveChannel(socket);
  socket.leave(workspaceRoom(workspaceId));
  socket.data.workspaceId = null;
  if (presence.remove(workspaceId, userId)) {
    io?.to(workspaceRoom(workspaceId)).emit(SERVER_EVENTS.presence, { workspaceId, userId, online: false });
  }
};

/** Live membership check with the socket's own token; throws 403 for non-members. */
const assertMember = async (socket: ChatSocket, workspaceId: string) => {
  const { isMember } = await checkAccess(workspaceId, `Bearer ${socket.data.token}`);
  if (!isMember) throw new AppError("You are not a member of this workspace", 403);
};

const onJoinWorkspace = async (socket: ChatSocket, payload: unknown): Promise<Ack> => {
  const parsed = joinWorkspacePayload.safeParse(payload);
  if (!parsed.success) return refuse(400, "A valid workspaceId is required");
  const { workspaceId } = parsed.data;

  const generation = ++socket.data.generation;
  await assertMember(socket, workspaceId);
  if (generation !== socket.data.generation || !socket.connected) {
    return refuse(409, "Superseded by a later join");
  }

  if (socket.data.workspaceId !== workspaceId) {
    leaveWorkspace(socket);
    socket.join(workspaceRoom(workspaceId));
    socket.data.workspaceId = workspaceId;
    if (presence.add(workspaceId, socket.data.userId)) {
      socket
        .to(workspaceRoom(workspaceId))
        .emit(SERVER_EVENTS.presence, { workspaceId, userId: socket.data.userId, online: true });
    }
  }
  return { ok: true, data: { workspaceId, online: presence.list(workspaceId) } };
};

const onJoinChannel = async (socket: ChatSocket, payload: unknown): Promise<Ack> => {
  const parsed = channelPayload.safeParse(payload);
  if (!parsed.success) return refuse(400, "A valid channelId is required");
  const { channelId } = parsed.data;
  const workspaceId = socket.data.workspaceId;
  if (!workspaceId) return refuse(409, "Join a workspace first");

  const generation = ++socket.data.generation;
  // Checked again: a member removed while the hook failed is refused here.
  await assertMember(socket, workspaceId);
  // Private groups and direct messages of others are "not found", as over REST.
  const channel = await Channel.findOne({ _id: channelId, ...visibleFilter(workspaceId, socket.data.userId) })
    .select("_id")
    .lean();
  if (!channel) throw new AppError("Channel not found", 404);
  if (generation !== socket.data.generation || socket.data.workspaceId !== workspaceId || !socket.connected) {
    return refuse(409, "Superseded by a later join");
  }

  if (socket.data.channelId !== channelId) {
    leaveChannel(socket);
    socket.join(channelRoom(channelId));
    socket.data.channelId = channelId;
  }
  return { ok: true, data: { channelId } };
};

const onTyping = (socket: ChatSocket, payload: unknown) => {
  const parsed = channelPayload.safeParse(payload);
  if (!parsed.success || parsed.data.channelId !== socket.data.channelId) return;
  const now = Date.now();
  if (now - socket.data.lastTypingAt < TYPING_THROTTLE_MS) return;
  socket.data.lastTypingAt = now;
  socket
    .to(channelRoom(parsed.data.channelId))
    .emit(SERVER_EVENTS.typing, { channelId: parsed.data.channelId, userId: socket.data.userId });
};

/**
 * The handshake's access token: `auth.token` (API clients, tests), else the
 * `Authorization: Bearer` header the gateway sets from the browser's httpOnly
 * session cookie (the page itself never sees the token).
 */
const handshakeToken = (socket: Socket): string | null => {
  const fromAuth = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
  if (typeof fromAuth === "string" && fromAuth.length > 0) return fromAuth;
  const header = socket.handshake.headers.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ") && header.length > 7) return header.slice(7);
  return null;
};

/** Handshake: verify the access token and cap the sockets per user. */
const authenticateSocket = (secret: string) => (socket: Socket, next: (error?: Error) => void) => {
  const token = handshakeToken(socket);
  if (token === null) {
    return next(new Error("Authentication required"));
  }
  let userId: string;
  let expiresAt: number;
  try {
    ({ userId } = verifyAccessToken(token, secret));
    const exp = (jwt.decode(token) as { exp?: unknown } | null)?.exp;
    if (typeof exp !== "number") throw new Error("no exp");
    expiresAt = exp * 1000;
  } catch {
    return next(new Error("Invalid or expired access token"));
  }
  if ((socketsPerUser.get(userId) ?? 0) >= MAX_SOCKETS_PER_USER) {
    return next(new Error("Too many open connections. Close a tab and try again."));
  }

  const state: SocketState = {
    userId,
    token,
    workspaceId: null,
    channelId: null,
    generation: 0,
    lastTypingAt: 0,
    windowStartedAt: Date.now(),
    windowEvents: 0,
    expiresAt,
  };
  socket.data = state;
  next();
};

const onConnection = (socket: ChatSocket) => {
  const { userId } = socket.data;
  socketsPerUser.set(userId, (socketsPerUser.get(userId) ?? 0) + 1);
  // Events meant for this user only (private groups, direct messages, read state).
  socket.join(userRoom(userId));
  socket.data.expiryTimer = setTimeout(() => {
    socket.emit(SERVER_EVENTS.sessionExpired);
    socket.disconnect(true);
  }, Math.min(Math.max(socket.data.expiresAt - Date.now(), 0), MAX_TIMER_MS));

  const handle =
    (run: (payload: unknown) => Promise<Ack>) =>
    (payload: unknown, ack: unknown) => {
      const reply = ackOf(ack);
      if (!allowEvent(socket)) {
        reply(refuse(429, "Too many requests. Please slow down."));
        return;
      }
      run(payload).then(reply, (error) => reply(toAck(error)));
    };

  socket.on(CLIENT_EVENTS.joinWorkspace, handle((payload) => onJoinWorkspace(socket, payload)));
  socket.on(CLIENT_EVENTS.joinChannel, handle((payload) => onJoinChannel(socket, payload)));
  socket.on(
    CLIENT_EVENTS.leaveChannel,
    handle(async () => {
      socket.data.generation += 1;
      leaveChannel(socket);
      return { ok: true };
    })
  );
  socket.on(CLIENT_EVENTS.typing, (payload: unknown) => {
    if (allowEvent(socket)) onTyping(socket, payload);
  });

  socket.on("disconnect", () => {
    clearTimeout(socket.data.expiryTimer);
    leaveWorkspace(socket);
    const remaining = (socketsPerUser.get(userId) ?? 1) - 1;
    if (remaining > 0) socketsPerUser.set(userId, remaining);
    else socketsPerUser.delete(userId);
  });
};

/** Attach Socket.IO to chat-service's HTTP server (same port, path /socket.io). */
export const attachRealtime = (server: HttpServer, options: RealtimeOptions = {}): Server => {
  const secret = requireSecret("JWT_ACCESS_SECRET");
  checkAccess = options.checkAccess ?? getWorkspaceAccess;
  presence = new Presence();
  socketsPerUser = new Map();

  io = new Server(server, {
    path: SOCKET_PATH,
    // WebSocket only: no long-polling, so there are no HTTP polling requests
    // for the gateway to route and no sticky sessions to need.
    transports: ["websocket"],
    serveClient: false,
    maxHttpBufferSize: MAX_SOCKET_PAYLOAD_BYTES,
    connectTimeout: CONNECT_TIMEOUT_MS,
  });
  io.use(authenticateSocket(secret));
  io.on("connection", (socket) => onConnection(socket as ChatSocket));
  return io;
};

/**
 * Close every socket WITHOUT telling clients not to come back (a transport
 * close, not a server disconnect): they reconnect, to this process after a
 * restart or to the next one. Call before the HTTP server closes, because
 * upgraded connections would otherwise hold server.close() open.
 */
export const closeRealtime = () => {
  if (!io) return;
  io.engine.close();
  io = null;
};

/** Push to everyone viewing the channel. No-op while Socket.IO is not attached. */
export const emitToChannel = (channelId: unknown, event: string, payload: unknown) => {
  io?.to(channelRoom(String(channelId))).emit(event, payload);
};

/** Push to everyone in the workspace (channel list, presence). */
export const emitToWorkspace = (workspaceId: string, event: string, payload: unknown) => {
  io?.to(workspaceRoom(workspaceId)).emit(event, payload);
};

/** Push to every socket of these users (all their tabs). */
export const emitToUsers = (userIds: readonly string[], event: string, payload: unknown) => {
  if (!io || userIds.length === 0) return;
  io.to([...new Set(userIds)].map(userRoom)).emit(event, payload);
};

/**
 * Push to everyone who may see the channel: the whole workspace for a public
 * channel, only the members of a private group or direct message.
 */
export const emitToChannelAudience = (
  channel: Pick<StoredChannel, "workspaceId" | "type" | "memberIds">,
  event: string,
  payload: unknown
) => {
  if (isMembersOnly(channel)) emitToUsers(channel.memberIds ?? [], event, payload);
  else emitToWorkspace(channel.workspaceId, event, payload);
};

/**
 * This user is no longer in a private group: their sockets leave its room at
 * once (no more messages or typing from it) and are told, so the page can drop
 * it. Returns how many sockets were in the room.
 */
export const removeUserFromChannel = async (workspaceId: string, channelId: string, userId: string): Promise<number> => {
  if (!io) return 0;
  let affected = 0;
  for (const remote of await io.in(channelRoom(channelId)).fetchSockets()) {
    const socket = io.sockets.sockets.get(remote.id) as ChatSocket | undefined;
    if (!socket || socket.data.userId !== userId) continue;
    socket.data.generation += 1;
    leaveChannel(socket);
    affected += 1;
  }
  emitToUsers([userId], SERVER_EVENTS.channelRemoved, { workspaceId, channelId });
  return affected;
};

/**
 * The owner removed this member: their sockets leave the workspace's rooms at
 * once and are told why. Returns how many sockets were affected.
 */
export const removeMemberSockets = async (workspaceId: string, userId: string): Promise<number> => {
  if (!io) return 0;
  const sockets = await io.in(workspaceRoom(workspaceId)).fetchSockets();
  let affected = 0;
  for (const remote of sockets) {
    const socket = io.sockets.sockets.get(remote.id) as ChatSocket | undefined;
    if (!socket || socket.data.userId !== userId) continue;
    socket.data.generation += 1;
    leaveWorkspace(socket);
    socket.emit(SERVER_EVENTS.workspaceRemoved, { workspaceId });
    affected += 1;
  }
  return affected;
};
