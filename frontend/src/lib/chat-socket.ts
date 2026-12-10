import { io, type Socket } from "socket.io-client";
import type { ChatAck, ChatConnectionState } from "../types/chat.types";

/*
 * The team chat's live connection (Phase 7, docs/reference/api.md §5d).
 *
 * Framework-free (no React, store or axios imports) so it can be tested
 * against a real Socket.IO server (tests/client-chat-socket.test.ts).
 *
 * - WebSocket only, through the gateway, path /socket.io.
 * - In the web app the access token is the httpOnly session cookie, which the
 *   browser sends with the WebSocket handshake (the gateway passes it on to
 *   chat-service); the page never sees it. Non-browser callers (tests) may
 *   pass `getToken` instead, read again on every connection attempt.
 * - A refused token (`connect_error` "Invalid or expired access token") or
 *   the server's `session:expired` renews the session (the shared refresh
 *   coordinator, which sets new cookies) and connects again. The server does not reconnect such
 *   sockets by itself, so this does; at most twice in a row without a
 *   successful connection, so a token the server keeps refusing cannot loop.
 * - "Too many open connections" is final: nothing is retried.
 * - Network drops are retried by Socket.IO itself, with back-off.
 * - `onConnected` runs after every (re)connection: the caller joins its
 *   rooms again and catches up on what it missed (rooms do not survive a
 *   reconnect).
 */

export const SOCKET_PATH = "/socket.io";

/** Messages of the server's handshake refusals (§5d). */
export const AUTH_REFUSALS = ["Authentication required", "Invalid or expired access token"];
export const TOO_MANY_CONNECTIONS = "Too many open connections. Close a tab and try again.";

/** Auth renewals in a row without a successful connection before giving up. */
const MAX_RENEWALS_IN_A_ROW = 2;

export interface ChatSocketOptions {
  url: string;
  /**
   * Optional explicit access token, read on every connection attempt (tests,
   * non-browser clients). Without it the session cookie authenticates.
   */
  getToken?: () => string | null;
  /**
   * Renew the session, given when the refused connection attempt started (a
   * renewal finished after that is reused). Rejects when the session is over
   * (the app then signs out) or the server is unreachable.
   */
  renewSession: (attemptStartedAt: number) => Promise<void>;
  onConnectionChange: (state: ChatConnectionState) => void;
  /** After every successful (re)connection; `reconnected` is false the first time. */
  onConnected: (reconnected: boolean) => void;
  /** Connecting cannot succeed without the user doing something (too many tabs, session over). */
  onFatal: (message: string) => void;
  /** Wait before trying again after a renewal failed for a network reason. */
  retryDelayMs?: number;
}

export interface ChatSocket {
  readonly socket: Socket;
  /** Emit a client event and wait for its acknowledgement (§5d), 8 s at most. */
  request<T = unknown>(event: string, payload?: unknown): Promise<ChatAck<T>>;
  close(): void;
}

export const openChatSocket = (options: ChatSocketOptions): ChatSocket => {
  let lastAttemptAt = 0;
  let renewalsInARow = 0;
  let closed = false;
  let connectedBefore = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const socket: Socket = io(options.url, {
    path: SOCKET_PATH,
    transports: ["websocket"],
    autoConnect: false,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10_000,
    // Sends the session cookie with the handshake (same-site; see §5d).
    withCredentials: true,
    auth: (cb) => {
      lastAttemptAt = Date.now();
      const token = options.getToken?.();
      cb(token ? { token } : {});
    },
  });

  const renewAndConnect = async () => {
    if (closed) return;
    if (renewalsInARow >= MAX_RENEWALS_IN_A_ROW) {
      options.onConnectionChange("offline");
      options.onFatal("Live updates are unavailable: your session could not be renewed. Reload the page.");
      return;
    }
    renewalsInARow++;
    options.onConnectionChange("reconnecting");
    try {
      await options.renewSession(lastAttemptAt);
    } catch (error) {
      if (closed) return;
      // Session over: the refresh coordinator has already signed the user out.
      if ((error as { name?: string } | null)?.name === "SessionExpiredError") {
        options.onConnectionChange("offline");
        return;
      }
      // Server unreachable: keep the session and try again a little later.
      renewalsInARow--;
      retryTimer = setTimeout(() => void renewAndConnect(), options.retryDelayMs ?? 5000);
      return;
    }
    if (!closed) socket.connect();
  };

  socket.on("connect", () => {
    renewalsInARow = 0;
    options.onConnectionChange("live");
    options.onConnected(connectedBefore);
    connectedBefore = true;
  });

  socket.on("connect_error", (error: Error) => {
    if (closed) return;
    if (error.message === TOO_MANY_CONNECTIONS) {
      options.onConnectionChange("offline");
      options.onFatal(TOO_MANY_CONNECTIONS);
      return;
    }
    if (AUTH_REFUSALS.includes(error.message)) {
      void renewAndConnect();
      return;
    }
    // A network error: Socket.IO keeps retrying while `socket.active`.
    options.onConnectionChange(socket.active ? "reconnecting" : "offline");
  });

  socket.on("disconnect", (reason) => {
    if (closed) return;
    // The server ends the connection when the access token expires
    // (`session:expired` comes first); Socket.IO does not reconnect those.
    if (reason === "io server disconnect") {
      void renewAndConnect();
      return;
    }
    options.onConnectionChange(socket.active ? "reconnecting" : "offline");
  });

  options.onConnectionChange("connecting");
  socket.connect();

  return {
    socket,
    async request<T>(event: string, payload?: unknown): Promise<ChatAck<T>> {
      try {
        const ack =
          payload === undefined
            ? await socket.timeout(8000).emitWithAck(event)
            : await socket.timeout(8000).emitWithAck(event, payload);
        return ack as ChatAck<T>;
      } catch {
        return { ok: false, status: 504, error: "No answer from the chat server." };
      }
    },
    close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      socket.removeAllListeners();
      socket.disconnect();
    },
  };
};
