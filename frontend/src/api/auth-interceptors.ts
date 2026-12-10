import type { AxiosInstance } from "axios";
import {
  RefreshUnavailableError,
  type SessionRefreshCoordinator,
} from "../lib/token-refresh";

/**
 * Endpoints whose 401 means "wrong credentials / no session", never "access
 * token expired": refreshing for them is pointless or harmful.
 */
export const NO_REFRESH_PATHS = ["/auth/login", "/auth/register", "/auth/refresh", "/auth/logout"];

const isNoRefreshPath = (url: string | undefined) =>
  Boolean(url && NO_REFRESH_PATHS.some((path) => url.endsWith(path)));

/**
 * httpOnly-cookie sessions: every request is sent with credentials (the
 * browser attaches the session cookies; the page never sees a token). On a
 * 401 the session is renewed once through the shared coordinator and the
 * request retried (P1-A12). Kept separate from the axios instance setup so it
 * can be tested with a fake adapter.
 */
export const attachAuthInterceptors = (
  instance: AxiosInstance,
  deps: {
    coordinator: Pick<SessionRefreshCoordinator, "refreshSession">;
    now?: () => number;
  }
) => {
  const now = deps.now ?? (() => Date.now());

  instance.interceptors.request.use((config) => {
    config.withCredentials = true;
    // When it left: a renewal that finishes after this is reused on a 401.
    config.authSentAt = now();
    return config;
  });

  instance.interceptors.response.use(
    (response) => response,
    async (error) => {
      const originalRequest = error.config;

      if (
        error.response?.status !== 401 ||
        !originalRequest ||
        originalRequest._retry ||
        originalRequest.skipAuthRefresh ||
        isNoRefreshPath(originalRequest.url)
      ) {
        return Promise.reject(error);
      }

      // Retried at most once: a 401 after a successful renewal is final, so
      // there is no refresh loop.
      originalRequest._retry = true;

      try {
        await deps.coordinator.refreshSession(originalRequest.authSentAt);
      } catch (refreshError) {
        // Temporarily unable to renew: surface that (the user is still
        // signed in). Session over: reject with the original 401, which
        // callers already map to "session expired" (the session is cleared).
        if (refreshError instanceof RefreshUnavailableError) {
          return Promise.reject(refreshError);
        }
        return Promise.reject(error);
      }

      return instance(originalRequest);
    }
  );
};
