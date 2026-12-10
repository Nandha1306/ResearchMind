import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { User } from "../types/auth.types";

/*
 * httpOnly-cookie sessions: the access and refresh tokens are cookies the
 * page cannot read, so this store never holds them. It keeps who is signed in
 * (for the UI and the route guards) and a session counter.
 */
interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /**
   * Monotonic counter identifying the current sign-in session.
   *
   * Bumped by login, register AND logout. An in-flight session renewal
   * captures this value before it starts and, if it has changed by the time
   * the response lands, revokes the cookies that renewal set -- otherwise a
   * refresh that was already on the wire when the user signed out would
   * silently resurrect the previous session. Transient by design: never
   * persisted.
   */
  sessionId: number;
  login: (user: User) => void;
  register: (user: User) => void;
  logout: () => void;
  setUser: (user: User | null) => void;
  setLoading: (isLoading: boolean) => void;
}

/**
 * Persisted shape version. Version 0 kept both tokens in localStorage; on
 * upgrade those entries are dropped and the user signs in once more, which
 * sets the httpOnly cookies.
 */
export const AUTH_STORE_VERSION = 1;

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      sessionId: 0,
      login: (user) =>
        set((state) => ({
          user,
          isAuthenticated: true,
          isLoading: false,
          sessionId: state.sessionId + 1,
        })),
      register: (user) =>
        set((state) => ({
          user,
          isAuthenticated: true,
          isLoading: false,
          sessionId: state.sessionId + 1,
        })),
      /**
       * Clears authentication state only.
       *
       * This is NOT the application sign-out. Use `signOutClientSession()` in
       * `lib/session.ts`, which also clears the cookies on the server,
       * workspace state and the query cache. This action stays narrow because
       * the axios interceptor calls it on an unrecoverable 401.
       */
      logout: () =>
        set((state) => ({
          user: null,
          isAuthenticated: false,
          isLoading: false,
          sessionId: state.sessionId + 1,
        })),
      setUser: (user) =>
        set({
          user,
          isAuthenticated: !!user,
        }),
      setLoading: (isLoading) => set({ isLoading }),
    }),
    {
      name: "researchmind-auth",
      version: AUTH_STORE_VERSION,
      storage: createJSONStorage(() => localStorage),
      // Who is signed in; never a token.
      partialize: (state) => ({
        user: state.user,
        isAuthenticated: state.isAuthenticated,
      }),
      // Pre-cookie entries held tokens: discard them (signed out).
      migrate: () => ({ user: null, isAuthenticated: false }),
    }
  )
);
