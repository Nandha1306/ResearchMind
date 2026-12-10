import axios from "axios";
import { useAuthStore } from "../store/auth.store";
import { clearClientSession } from "../lib/session";
import { attachAuthInterceptors } from "./auth-interceptors";
import {
  createSessionRefreshCoordinator,
  parseRenewedAt,
  RefreshUnavailableError,
  SessionExpiredError,
} from "../lib/token-refresh";

// Trailing slashes stripped: `${API_URL}/ai/query` must not become `//ai/query`,
// which the gateway rejects as a non-canonical path (SEC-003).
export const API_URL = (import.meta.env.VITE_API_URL || "http://localhost:5000/api").replace(/\/+$/, "");

declare module "axios" {
  interface AxiosRequestConfig {
    /** Do not attempt a session renewal when this request returns 401. */
    skipAuthRefresh?: boolean;
    /** Internal: this request has already been retried after a renewal. */
    _retry?: boolean;
    /** Internal: when the request was sent (ms), for renewal de-duplication. */
    authSentAt?: number;
  }
}

/** Key under which zustand persists the auth store (see auth.store.ts). No tokens are stored. */
export const AUTH_STORAGE_KEY = "researchmind-auth";

/** When any tab last renewed the session (ms since epoch). Not a secret: just a timestamp. */
export const SESSION_RENEWED_KEY = "researchmind-session-renewed-at";

/*
 * httpOnly-cookie sessions: the gateway reads the session from cookies, so
 * every request goes with credentials. The tokens are never visible here.
 */
const axiosInstance = axios.create({
  baseURL: API_URL,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

/** Best-effort server sign-out: revoke the refresh cookie and clear both cookies. Never throws. */
export const revokeSessionQuietly = (): void => {
  void axios.post(`${API_URL}/auth/logout`, undefined, { withCredentials: true }).catch(() => undefined);
};

let lastRenewedInMemory = 0;

/** One renewal coordinator for axios, the SSE client, the chat socket and sign-out (P1-A12). */
export const tokenRefresh = createSessionRefreshCoordinator({
  getSession: () => {
    const state = useAuthStore.getState();
    return {
      isAuthenticated: state.isAuthenticated,
      sessionId: state.sessionId,
      userId: state.user?.id ?? null,
    };
  },
  readLastRenewedAt: () => {
    let stored = 0;
    try {
      stored = parseRenewedAt(localStorage.getItem(SESSION_RENEWED_KEY));
    } catch {
      // Storage unavailable: this tab's own mark still works.
    }
    return Math.max(stored, lastRenewedInMemory);
  },
  markRenewed: (at) => {
    lastRenewedInMemory = Math.max(lastRenewedInMemory, at);
    try {
      localStorage.setItem(SESSION_RENEWED_KEY, String(at));
    } catch {
      // Storage unavailable: other tabs fall back to Web Locks and the race wait.
    }
  },
  requestRefresh: async () => {
    // Plain axios (no interceptors): a 401 here must not recurse.
    await axios.post(`${API_URL}/auth/refresh`, undefined, { withCredentials: true });
  },
  endSession: clearClientSession,
  revokeSession: revokeSessionQuietly,
  withExclusiveLock: (fn) => {
    const locks = (globalThis.navigator as Navigator | undefined)?.locks;
    return locks ? locks.request("researchmind-token-refresh", fn) : fn();
  },
});

// Send cookies; on 401 renew the session once (shared coordinator) and retry.
attachAuthInterceptors(axiosInstance, { coordinator: tokenRefresh });

/**
 * Renew the session for non-axios requests (the SSE streams, the chat
 * socket). `sentAt` is when the rejected request went out, so a renewal that
 * already happened elsewhere is reused instead of repeated.
 */
export const renewSession = async (sentAt?: number): Promise<void> => {
  try {
    await tokenRefresh.refreshSession(sentAt);
  } catch (error) {
    if (error instanceof RefreshUnavailableError) {
      throw error;
    }
    throw error instanceof SessionExpiredError ? error : new SessionExpiredError();
  }
};

export default axiosInstance;
