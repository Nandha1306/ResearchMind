/**
 * Session cookies (httpOnly-cookie sessions).
 *
 * The browser never sees a token: auth-service sets both tokens as httpOnly
 * cookies on sign-in and refresh, and clears them on sign-out. The gateway
 * turns the access cookie into the usual `Authorization: Bearer` header
 * before proxying, so every other service keeps verifying a Bearer token and
 * knows nothing about cookies.
 *
 * - ACCESS_COOKIE  Path=/          sent with every request to the gateway
 * - REFRESH_COOKIE Path=/api/auth  sent only to refresh and sign-out
 *
 * Both are HttpOnly (no script can read them) and SameSite (Lax by default),
 * and Secure in production; see services/auth-service/src/config/auth-cookies.ts.
 */

export const ACCESS_COOKIE = "rm_access";
export const REFRESH_COOKIE = "rm_refresh";

/** The refresh cookie's Path: the auth routes as the browser sees them on the gateway. */
export const REFRESH_COOKIE_PATH = "/api/auth";

/** Longest Cookie header value parsed (a browser sends at most a few KB). */
const MAX_COOKIE_HEADER_LENGTH = 16_384;

/**
 * Read one cookie from a `Cookie` request header. Returns null when it is
 * missing, empty or not decodable. The first occurrence wins, as browsers
 * send the most specific path first.
 */
export const readCookie = (header: unknown, name: string): string | null => {
  const raw = Array.isArray(header) ? header.join("; ") : header;
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_COOKIE_HEADER_LENGTH) {
    return null;
  }
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1);
    }
    try {
      value = decodeURIComponent(value);
    } catch {
      return null;
    }
    return value.length > 0 ? value : null;
  }
  return null;
};

/** True when the request carries either session cookie. */
export const hasSessionCookie = (header: unknown): boolean =>
  readCookie(header, ACCESS_COOKIE) !== null || readCookie(header, REFRESH_COOKIE) !== null;
