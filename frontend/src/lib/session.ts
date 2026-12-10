import { useAuthStore } from "../store/auth.store";
import { useWorkspaceStore } from "../store/workspace.store";
import { queryClient } from "./queryClient";
import { authApi } from "../api/auth.api";
import { AUTH_STORAGE_KEY, tokenRefresh } from "../api/axios";
import {
  decideCrossTabAuthChange,
  parsePersistedAuth,
  revokeCurrentSession,
} from "./token-refresh";

/**
 * Tears down every piece of client state that belongs to the signed-in user.
 *
 * This is the single canonical place that ends a session. It is deliberately
 * hook-free so the axios interceptor can call it from a 401 handler, and it
 * never navigates -- routing is the caller's job (`useSignOut`), because
 * `ProtectedRoute` already redirects once `isAuthenticated` flips to false.
 *
 * Order matters: workspace state and the query cache are cleared BEFORE auth,
 * so no component can observe "authenticated with the previous user's data".
 */
export const clearClientSession = (): void => {
  // Workspace list, current workspace, and the WS-001 resolution flags. Returns
  // the store to its unresolved shape so the next sign-in re-fetches instead of
  // reusing the previous user's list.
  useWorkspaceStore.getState().clearWorkspaceState();

  // Documents and anything else cached per user. removeQueries() drops the
  // entries outright rather than marking them stale, so a remount cannot paint
  // the previous user's data for a frame before refetching.
  queryClient.cancelQueries();
  queryClient.removeQueries();

  // Auth last: this is what flips `isAuthenticated` and triggers the redirect.
  useAuthStore.getState().logout();

  // Zustand's persist middleware writes the cleared state back to localStorage
  // synchronously, but drop the keys outright so nothing survives a partialize
  // change or a half-written entry.
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
    localStorage.removeItem("researchmind-workspace");
  } catch {
    // Storage can be unavailable (private mode, blocked cookies). The in-memory
    // stores are already cleared, which is what actually gates access.
  }
};

/** Guards against a second sign-out while the first is still running. */
let signOutInFlight = false;

/**
 * Full application sign-out.
 *
 * Asks the server to revoke the refresh cookie and clear both session
 * cookies (best effort; see revokeCurrentSession: a renewal in flight is
 * awaited first, so its cookies are the ones cleared), then clears client
 * state unconditionally. A failed revocation must never leave the user
 * stranded inside the authenticated app; the caller is told whether it
 * succeeded.
 */
export const signOutClientSession = async (): Promise<{ revoked: boolean }> => {
  if (signOutInFlight) {
    return { revoked: false };
  }
  signOutInFlight = true;

  try {
    const revoked = await revokeCurrentSession({
      waitForPendingRefresh: () => tokenRefresh.waitForPendingRefresh(),
      logout: () => authApi.logout(),
    });
    return { revoked };
  } finally {
    clearClientSession();
    signOutInFlight = false;
  }
};

let crossTabSyncInstalled = false;

/**
 * Keep this tab's session consistent with other tabs (P1-A12). All tabs
 * share one set of session cookies, so: end the session here when another
 * tab signs out (it has already cleared the cookies), and reload when an
 * account signs in elsewhere (the cookies now belong to it). Call once at
 * startup.
 */
export const installCrossTabSessionSync = (): void => {
  if (crossTabSyncInstalled || typeof window === "undefined") return;
  crossTabSyncInstalled = true;

  window.addEventListener("storage", (event) => {
    if (event.key !== AUTH_STORAGE_KEY && event.key !== null) return;

    const state = useAuthStore.getState();
    const persisted = parsePersistedAuth(
      event.key === null ? null : event.newValue
    );
    const action = decideCrossTabAuthChange(
      {
        isAuthenticated: state.isAuthenticated,
        userId: state.user?.id ?? null,
      },
      persisted
    );

    if (action === "signed-out") {
      // Clearing bumps the session counter, so a renewal still in flight in
      // this tab revokes the cookies it would set (see token-refresh.ts).
      clearClientSession();
    } else if (action === "reload") {
      window.location.reload();
    }
  });
};
