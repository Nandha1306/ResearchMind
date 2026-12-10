import type { CookieOptions, Response } from "express";
import jwt from "jsonwebtoken";
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
} from "../../../../packages/shared/auth/auth-cookies";

/**
 * Cookie attributes for the session cookies (see packages/shared/auth/auth-cookies.ts).
 *
 *   AUTH_COOKIE_SECURE    "true" | "false". Default: true when NODE_ENV is
 *                         "production", otherwise false (local http dev).
 *   AUTH_COOKIE_SAMESITE  "lax" (default) | "strict" | "none". "none" is only
 *                         for an app and API on different sites, needs
 *                         Secure, and is blocked by browsers that refuse
 *                         third-party cookies (Safari by default): serve the
 *                         API on the app's site instead.
 *
 * Both cookies are always HttpOnly and carry no Domain (they belong to the
 * host that set them: the gateway, as the browser sees it). An invalid value
 * stops auth-service at startup with the variable name only.
 */

export type SameSiteSetting = "lax" | "strict" | "none";

export interface AuthCookieSettings {
  secure: boolean;
  sameSite: SameSiteSetting;
}

export type AuthCookieSettingsResult =
  | { ok: true; settings: AuthCookieSettings }
  | { ok: false; message: string };

export const readAuthCookieSettings = (env: NodeJS.ProcessEnv = process.env): AuthCookieSettingsResult => {
  const secureRaw = env.AUTH_COOKIE_SECURE?.trim().toLowerCase();
  let secure: boolean;
  if (secureRaw === undefined || secureRaw === "") {
    secure = env.NODE_ENV === "production";
  } else if (secureRaw === "true" || secureRaw === "false") {
    secure = secureRaw === "true";
  } else {
    return { ok: false, message: 'AUTH_COOKIE_SECURE must be "true" or "false"' };
  }

  const sameSiteRaw = env.AUTH_COOKIE_SAMESITE?.trim().toLowerCase();
  let sameSite: SameSiteSetting = "lax";
  if (sameSiteRaw !== undefined && sameSiteRaw !== "") {
    if (sameSiteRaw !== "lax" && sameSiteRaw !== "strict" && sameSiteRaw !== "none") {
      return { ok: false, message: 'AUTH_COOKIE_SAMESITE must be "lax", "strict" or "none"' };
    }
    sameSite = sameSiteRaw;
  }

  if (sameSite === "none" && !secure) {
    return { ok: false, message: 'AUTH_COOKIE_SAMESITE "none" requires AUTH_COOKIE_SECURE=true' };
  }

  return { ok: true, settings: { secure, sameSite } };
};

/** Startup check: one "refusing to start" line naming the variable, exit 1. */
export const assertAuthCookieSettings = (serviceName: string, env: NodeJS.ProcessEnv = process.env): void => {
  const result = readAuthCookieSettings(env);
  if (!result.ok) {
    console.error(`[${serviceName}] refusing to start: ${result.message}`);
    process.exit(1);
  }
};

/** Read per call so tests can change the environment; fails closed. */
const settings = (): AuthCookieSettings => {
  const result = readAuthCookieSettings(process.env);
  if (!result.ok) throw new Error(result.message);
  return result.settings;
};

const baseOptions = (path: string): CookieOptions => {
  const { secure, sameSite } = settings();
  return { httpOnly: true, secure, sameSite, path };
};

/** Milliseconds until the token's `exp`; the cookie lives exactly as long. */
const lifetimeMs = (token: string): number | undefined => {
  const exp = (jwt.decode(token) as { exp?: unknown } | null)?.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp)) return undefined;
  return Math.max(0, exp * 1000 - Date.now());
};

/** Set both session cookies (sign-in, registration, refresh). */
export const setSessionCookies = (res: Response, tokens: { accessToken: string; refreshToken: string }): void => {
  res.cookie(ACCESS_COOKIE, tokens.accessToken, { ...baseOptions("/"), maxAge: lifetimeMs(tokens.accessToken) });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...baseOptions(REFRESH_COOKIE_PATH),
    maxAge: lifetimeMs(tokens.refreshToken),
  });
};

/** Remove both session cookies (sign-out). Attributes must match the ones they were set with. */
export const clearSessionCookies = (res: Response): void => {
  res.clearCookie(ACCESS_COOKIE, baseOptions("/"));
  res.clearCookie(REFRESH_COOKIE, baseOptions(REFRESH_COOKIE_PATH));
};
