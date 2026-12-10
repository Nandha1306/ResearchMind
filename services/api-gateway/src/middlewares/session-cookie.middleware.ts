import type { NextFunction, Request, Response } from "express";
import {
  ACCESS_COOKIE,
  hasSessionCookie,
  readCookie,
} from "../../../../packages/shared/auth/auth-cookies";

/**
 * httpOnly-cookie sessions at the edge (see packages/shared/auth/auth-cookies.ts).
 *
 * sessionCookieToBearer: a browser request carries the access token in the
 * `rm_access` cookie. When the request has no Authorization header of its
 * own, the cookie becomes `Authorization: Bearer <token>`, so the gateway's
 * `authenticate`, the per-user limiters and every service keep working on a
 * Bearer token exactly as before. An explicit Authorization header (API
 * clients, tests) wins.
 *
 * rejectCrossSiteWrites: cookies are attached by the browser automatically,
 * also to requests another site triggers (CSRF). SameSite=Lax already stops
 * most of them; this is the second layer. Every state-changing request
 * (anything but GET, HEAD, OPTIONS) must come from an allowed origin:
 *   - Origin present: it must pass the CORS_ORIGIN allow-list, else 403.
 *   - Origin absent but a session cookie present: the Referer's origin must
 *     pass instead, else 403. (Browsers send Origin on every cross-origin
 *     request and on same-origin POSTs, so this is rare.)
 *   - Neither: not a browser request carrying our cookies (curl, a service,
 *     a test with a Bearer header); let it through, it still needs a token.
 * Login and registration are covered too, which stops "login CSRF" (signing
 * the victim in to the attacker's account).
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const bearerFromCookie = (cookieHeader: unknown): string | null => {
  const token = readCookie(cookieHeader, ACCESS_COOKIE);
  return token ? `Bearer ${token}` : null;
};

export const sessionCookieToBearer = (req: Request, _res: Response, next: NextFunction) => {
  if (!req.headers.authorization) {
    const bearer = bearerFromCookie(req.headers.cookie);
    if (bearer) req.headers.authorization = bearer;
  }
  next();
};

const originOfReferer = (referer: unknown): string | undefined => {
  if (typeof referer !== "string" || referer.length === 0) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return undefined;
  }
};

const forbidden = (res: Response) =>
  res.status(403).json({
    success: false,
    message: "This request did not come from an allowed site.",
  });

export const createCrossSiteWriteGuard =
  (isAllowedOrigin: (origin: string | undefined) => boolean) =>
  (req: Request, res: Response, next: NextFunction) => {
    if (SAFE_METHODS.has(req.method)) return next();

    const origin = req.headers.origin;
    if (origin !== undefined) {
      return isAllowedOrigin(origin) ? next() : forbidden(res);
    }

    if (hasSessionCookie(req.headers.cookie)) {
      const refererOrigin = originOfReferer(req.headers.referer);
      return refererOrigin !== undefined && isAllowedOrigin(refererOrigin) ? next() : forbidden(res);
    }

    next();
  };

/**
 * For the WebSocket upgrade (chat): the access cookie as a Bearer header for
 * chat-service, which reads the token from the handshake's `auth.token` or,
 * failing that, from this header. Returns null when there is no cookie.
 */
export const bearerForUpgrade = (cookieHeader: unknown): string | null => bearerFromCookie(cookieHeader);
