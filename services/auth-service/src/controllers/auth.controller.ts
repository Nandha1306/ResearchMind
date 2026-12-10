import { Request, Response } from "express";
import { AuthRequest } from "../middlewares/auth.middleware";
import { registerUser, loginUser, refreshAccessToken, revokeRefreshToken, getCurrentUser } from "../services/auth.service";
import { asyncHandler } from "../../../../packages/shared/errors/asyncHandler";
import { REFRESH_COOKIE, readCookie } from "../../../../packages/shared/auth/auth-cookies";
import { clearSessionCookies, setSessionCookies } from "../config/auth-cookies";

/*
 * httpOnly-cookie sessions: tokens travel only in Set-Cookie headers and are
 * never put in a response body, so no script in the page can read them. (If
 * refresh returned them in its body, an XSS payload could simply call refresh
 * and read the new pair.)
 */

/** Register a new user account and sign them in. */
export const register = asyncHandler(
  async (req: Request, res: Response) => {
    const { user, accessToken, refreshToken } = await registerUser(req.body);
    setSessionCookies(res, { accessToken, refreshToken });

    res.status(201).json({
      success: true,
      message: "User registered successfully",
      data: { user },
    });
  }
);

/** Authenticate a user and start a session (cookies). */
export const login = asyncHandler(
  async (req: Request, res: Response) => {
    const { user, accessToken, refreshToken } = await loginUser(req.body);
    setSessionCookies(res, { accessToken, refreshToken });

    res.status(200).json({
      success: true,
      message: "Login successful",
      data: { user },
    });
  }
);

/**
 * Rotate the session: the refresh token comes from its cookie, a new pair is
 * set as cookies. A failure leaves the cookies alone: when two tabs refresh at
 * the same moment, the one that loses the race must not delete the cookies
 * the winner has just set.
 */
export const refresh = asyncHandler(
  async (req: Request, res: Response) => {
    const presented = readCookie(req.headers.cookie, REFRESH_COOKIE) ?? "";

    const tokens = await refreshAccessToken(presented);
    setSessionCookies(res, tokens);

    res.status(200).json({
      success: true,
      data: { refreshed: true },
    });
  }
);

/**
 * Sign out: revoke the refresh token in the caller's cookie and clear both
 * cookies. No access token is needed (an expired one must not stop a
 * sign-out), and the answer is the same whether anything was revoked.
 */
export const logout = asyncHandler(
  async (req: Request, res: Response) => {
    await revokeRefreshToken(readCookie(req.headers.cookie, REFRESH_COOKIE));
    clearSessionCookies(res);

    res.status(200).json({
      success: true,
      data: { message: "Logged out successfully" },
    });
  }
);

/** Return authenticated user's profile. */
export const me = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    const user = await getCurrentUser(
      req.user!.userId
    );

    res.status(200).json({
      success: true,
      data: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        avatar: user.avatar,
      },
    });
  }
);
