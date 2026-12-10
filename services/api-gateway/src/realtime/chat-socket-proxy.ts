import type { IncomingMessage } from "http";
import type { Duplex } from "stream";
import { createProxyMiddleware } from "http-proxy-middleware";
import { bearerForUpgrade } from "../middlewares/session-cookie.middleware";

/**
 * WebSocket proxy for chat live updates (Phase 7, PR 2).
 *
 * WebSocket upgrades never pass through the Express middleware chain (no
 * CORS, no path guard, no limiters), so this handler is attached to the HTTP
 * server's "upgrade" event and does its own checks before handing the socket
 * to chat-service:
 *
 * - Only the exact Socket.IO path `/socket.io/` is proxied; any other upgrade
 *   is answered 404 and closed.
 * - Browsers always send `Origin` on a WebSocket handshake: a present origin
 *   must pass the same CORS_ORIGIN allow-list as the REST API, otherwise 403.
 *   A request without one (not a browser) is let through: it still needs a
 *   valid access token, which chat-service checks in the Socket.IO handshake.
 * - Client-supplied internal and forwarding headers are removed (W6-SEC-03).
 * - httpOnly-cookie sessions: the browser sends the access cookie with the
 *   handshake. When the origin was checked (present and allowed), the cookie
 *   is passed on as `Authorization: Bearer`, which chat-service reads when the
 *   handshake carries no `auth.token`. Cookies themselves are never forwarded.
 * - `closeAll()` ends every proxied socket; shutdown calls it first, because
 *   upgraded connections would otherwise hold server.close() open. Clients
 *   see a dropped connection and reconnect.
 */

export const CHAT_SOCKET_PATH = "/socket.io/";

export interface ChatSocketProxyOptions {
  /** chat-service base URL. */
  target: string;
  isAllowedOrigin: (origin: string | undefined) => boolean;
  /** Header names a client must never be able to send upstream. */
  strippedHeaders: readonly string[];
}

const refuseUpgrade = (socket: Duplex, status: number, reason: string) => {
  socket.on("error", () => undefined);
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

export const createChatSocketUpgrade = ({ target, isAllowedOrigin, strippedHeaders }: ChatSocketProxyOptions) => {
  // ws stays off: http-proxy-middleware would then subscribe to "upgrade" on
  // its own and skip the checks below. Upgrades are handed over explicitly.
  const proxy = createProxyMiddleware({
    target,
    changeOrigin: true,
    on: {
      proxyReqWs: (proxyReq: any, req: any, socket: Duplex) => {
        for (const name of strippedHeaders) proxyReq.removeHeader(name);
        // A cookie-held token is honoured only for a checked browser origin
        // (cross-site WebSocket hijacking); an explicit header is kept.
        const bearer = req.headers?.origin !== undefined ? bearerForUpgrade(req.headers?.cookie) : null;
        if (bearer && !req.headers?.authorization) proxyReq.setHeader("authorization", bearer);
        proxyReq.removeHeader("cookie");
        // http-proxy ends the upstream socket only when the client's ends
        // cleanly or errors, not when it is destroyed (shutdown, a vanished
        // client): tie the two together so neither side is left open.
        proxyReq.once("upgrade", (_res: unknown, upstream: Duplex) => {
          socket.once("close", () => upstream.destroy());
          upstream.once("close", () => socket.destroy());
        });
      },
      error: (err: Error, _req: any, socket: any) => {
        console.error(`[Gateway WebSocket Proxy Error] ${err.message}`);
        if (socket && typeof socket.destroy === "function") socket.destroy();
      },
    },
  });

  const open = new Set<Duplex>();

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== CHAT_SOCKET_PATH) {
      refuseUpgrade(socket, 404, "Not Found");
      return;
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !isAllowedOrigin(origin)) {
      refuseUpgrade(socket, 403, "Forbidden");
      return;
    }
    open.add(socket);
    socket.once("close", () => open.delete(socket));
    proxy.upgrade(req, socket as any, head);
  };

  const closeAll = () => {
    for (const socket of open) socket.destroy();
    open.clear();
  };

  return Object.assign(handleUpgrade, { closeAll, openCount: () => open.size });
};
