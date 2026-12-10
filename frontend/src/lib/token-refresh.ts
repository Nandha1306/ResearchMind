/**
 * Session renewal coordination (P1-A12), for httpOnly-cookie sessions.
 *
 * The tokens live in httpOnly cookies the page cannot read: renewing the
 * session is a credentialed `POST /auth/refresh`, whose answer sets new
 * cookies. Every tab shares those cookies, so there is no token to hand
 * around; what has to be coordinated is WHEN to renew.
 *
 * Framework-free on purpose (no store, axios or React imports): the axios
 * interceptor, the SSE client, the chat socket and sign-out all share ONE
 * coordinator, and the logic can be unit-tested with fakes.
 *
 * Guarantees:
 *  - Single flight: concurrent 401s (axios, SSE, socket) share one refresh
 *    request. Refresh tokens rotate on every use (auth-service, P1-A11).
 *  - No redundant refresh: a request that failed BEFORE a renewal finished
 *    (in this tab or another: a shared "renewed at" mark in storage) simply
 *    retries; the cookies are already new.
 *  - Cross-tab safety: renewals are serialised across tabs (Web Locks when
 *    available). Without locks, a tab whose refresh is rejected because
 *    another tab renewed a moment earlier waits briefly for that tab's mark
 *    instead of ending the session.
 *  - Truthful failure: only an authentication rejection (401/403) from the
 *    refresh endpoint ends the session. A network error or 5xx keeps it, so a
 *    blip does not sign the user out.
 *  - Sign-out safety: a renewal that completes after the session changed
 *    (sign-out, another sign-in) is revoked straight away, so its new cookies
 *    cannot outlive the sign-out.
 */

export interface SessionSnapshot {
  isAuthenticated: boolean;
  sessionId: number;
  userId: string | null;
}

export interface SessionRefreshDeps {
  getSession(): SessionSnapshot;
  /** When the session was last renewed by ANY tab (ms since epoch), 0 if unknown. */
  readLastRenewedAt(): number;
  /** Record a successful renewal so other tabs (and later 401s) can see it. */
  markRenewed(at: number): void;
  /** POST /auth/refresh with credentials. Must reject with an error carrying `status` for HTTP failures. */
  requestRefresh(): Promise<void>;
  /** Tear the client session down (clearClientSession). */
  endSession(): void;
  /** Best effort: POST /auth/logout, which revokes the refresh cookie and clears both cookies. */
  revokeSession?(): void;
  /** Run `fn` exclusively across tabs; defaults to running it directly. */
  withExclusiveLock?<T>(fn: () => Promise<T>): Promise<T>;
  /**
   * After a rejected refresh, how long to keep checking for a renewal another
   * tab is about to record (it may have rotated the same refresh cookie a
   * moment earlier). Matters where Web Locks are unavailable. Default 1500 ms.
   */
  raceWaitMs?: number;
  /** Injectable for tests. */
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

/** The session is over (refresh token invalid, expired, revoked or reused). */
export class SessionExpiredError extends Error {
  constructor(message = "Your session has expired. Please sign in again.") {
    super(message);
    this.name = "SessionExpiredError";
  }
}

/** The refresh could not be completed right now (network, 5xx); the session is kept. */
export class RefreshUnavailableError extends Error {
  constructor(
    message = "Could not reach the server to renew your session. Please try again."
  ) {
    super(message);
    this.name = "RefreshUnavailableError";
  }
}

const httpStatusOf = (error: unknown): number | undefined => {
  const err = error as { status?: unknown; response?: { status?: unknown } } | null;
  const status = err?.response?.status ?? err?.status;
  return typeof status === "number" ? status : undefined;
};

const isAuthRejection = (error: unknown) => {
  const status = httpStatusOf(error);
  return status === 401 || status === 403;
};

export const createSessionRefreshCoordinator = (deps: SessionRefreshDeps) => {
  let inFlight: Promise<void> | null = null;
  const withLock = deps.withExclusiveLock ?? (<T>(fn: () => Promise<T>) => fn());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => Date.now());
  const raceWaitMs = deps.raceWaitMs ?? 1500;
  const RACE_POLL_MS = 250;

  const renewedSince = (time: number) => deps.readLastRenewedAt() > time;

  const endSessionIfStill = (startSessionId: number) => {
    if (deps.getSession().sessionId === startSessionId) {
      deps.endSession();
    }
  };

  const runRefresh = async (sentAt: number): Promise<void> => {
    const start = deps.getSession();
    if (!start.isAuthenticated) {
      throw new SessionExpiredError();
    }

    // The failed request went out before a renewal finished: its cookies were
    // old, the browser now holds new ones. Just retry.
    if (renewedSince(sentAt)) return;

    return withLock(async () => {
      if (deps.getSession().sessionId !== start.sessionId) {
        throw new SessionExpiredError("Your session changed. Please try again.");
      }
      // Another tab renewed while this one waited for the lock.
      if (renewedSince(sentAt)) return;

      try {
        await deps.requestRefresh();
      } catch (error) {
        if (!isAuthRejection(error)) {
          throw new RefreshUnavailableError();
        }
        // Rejected: possibly because another tab rotated the same refresh
        // cookie a moment earlier (without Web Locks the server answers this
        // tab's copy with 401 "already used"). That tab records its renewal as
        // soon as its response lands: wait briefly for it before concluding
        // the session is over.
        for (let waited = 0; ; waited += RACE_POLL_MS) {
          if (deps.getSession().sessionId !== start.sessionId) {
            throw new SessionExpiredError("Your session changed. Please try again.");
          }
          if (renewedSince(sentAt)) return;
          if (waited >= raceWaitMs) break;
          await sleep(RACE_POLL_MS);
        }

        endSessionIfStill(start.sessionId);
        // The refresh cookie is dead; clear whatever cookies are left (the
        // access cookie could still be valid for a few minutes).
        deps.revokeSession?.();
        throw new SessionExpiredError();
      }

      // Signed out (or into another account) while the request was on the
      // wire: never resurrect the old session. Revoke what was just issued.
      if (deps.getSession().sessionId !== start.sessionId) {
        deps.revokeSession?.();
        throw new SessionExpiredError("Your session changed. Please try again.");
      }

      deps.markRenewed(now());
    });
  };

  return {
    /**
     * Renew the session cookies. `sentAt` is when the failed request was sent
     * (default: now); a renewal that finished after it is reused instead of
     * repeated. Rejects with SessionExpiredError (session ended) or
     * RefreshUnavailableError (try again later, session kept).
     */
    refreshSession(sentAt?: number): Promise<void> {
      if (!inFlight) {
        inFlight = runRefresh(sentAt ?? now()).finally(() => {
          inFlight = null;
        });
      }
      return inFlight;
    },

    /** Resolves once any renewal in progress has settled (success or not). */
    async waitForPendingRefresh(): Promise<void> {
      if (inFlight) {
        await inFlight.catch(() => undefined);
      }
    },
  };
};

export type SessionRefreshCoordinator = ReturnType<typeof createSessionRefreshCoordinator>;

/** The persisted part of the auth store as another tab sees it. No tokens: those are httpOnly cookies. */
export interface PersistedAuth {
  isAuthenticated: boolean;
  userId: string | null;
}

/**
 * What a change to the persisted auth entry made by ANOTHER tab means for this
 * tab (window `storage` event). All tabs share one set of cookies, so:
 *  - "signed-out": the other tab signed out (cookies cleared) -> end here too
 *  - "reload":     an account signed in (the cookies now belong to it) -> reload
 *  - "ignore":     nothing relevant changed
 */
export const decideCrossTabAuthChange = (
  current: { isAuthenticated: boolean; userId: string | null },
  persisted: PersistedAuth | null
): "signed-out" | "reload" | "ignore" => {
  if (!persisted || !persisted.isAuthenticated) {
    return current.isAuthenticated ? "signed-out" : "ignore";
  }
  if (!current.isAuthenticated) {
    return "reload";
  }
  return persisted.userId !== current.userId ? "reload" : "ignore";
};

/** Parse the zustand-persist auth entry ("researchmind-auth"). */
export const parsePersistedAuth = (raw: string | null): PersistedAuth | null => {
  if (!raw) return null;
  try {
    const state = JSON.parse(raw)?.state;
    if (!state || typeof state !== "object") return null;
    return {
      userId: typeof state.user?.id === "string" ? state.user.id : null,
      isAuthenticated: state.isAuthenticated === true,
    };
  } catch {
    return null;
  }
};

/** Parse the shared "renewed at" mark (ms since epoch); 0 when missing or malformed. */
export const parseRenewedAt = (raw: string | null): number => {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
};

export interface RevokeDeps {
  /** Resolves once a renewal in progress (if any) has settled. */
  waitForPendingRefresh(): Promise<void>;
  /** POST /auth/logout with credentials, without automatic refresh. */
  logout(): Promise<unknown>;
}

/**
 * Sign-out on the server: revoke the refresh cookie and clear both cookies.
 * Never throws; resolves true when the server confirmed it. A renewal in
 * flight is awaited first, so the cookies it sets are the ones cleared. No
 * access token is needed (auth-service reads the refresh cookie).
 */
export const revokeCurrentSession = async (deps: RevokeDeps): Promise<boolean> => {
  try {
    await deps.waitForPendingRefresh();
    await deps.logout();
    return true;
  } catch {
    return false;
  }
};
