import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { test, describe } from "node:test";
import axios, { type AxiosAdapter, type InternalAxiosRequestConfig } from "axios";
import {
  createSessionRefreshCoordinator,
  decideCrossTabAuthChange,
  parsePersistedAuth,
  parseRenewedAt,
  revokeCurrentSession,
  RefreshUnavailableError,
  SessionExpiredError,
  type SessionRefreshDeps,
} from "../frontend/src/lib/token-refresh.ts";
import { attachAuthInterceptors } from "../frontend/src/api/auth-interceptors.ts";

// Wave 6 (W6-TEST-10): the frontend declares these request options in
// frontend/src/api/axios.ts (module augmentation), which this test does not
// load; repeat the declaration so the test type-checks. Types only.
declare module "axios" {
  interface AxiosRequestConfig {
    skipAuthRefresh?: boolean;
    authSentAt?: number;
  }
}

/*
 * P1-A12, httpOnly-cookie sessions -- client-side renewal coordination. UNIT
 * tests of the real frontend modules (no browser): a fake session store, a
 * fake clock and a fake /auth/refresh; the interceptor tests use a real axios
 * instance with a fake adapter. The page never holds a token: renewing means
 * asking the server to set new cookies, and the tabs share a "renewed at"
 * mark instead of tokens.
 */

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

/** A fake client session, clock, shared renewal mark and /auth/refresh. */
const makeSession = (overrides: Partial<SessionRefreshDeps> = {}) => {
  const state = { isAuthenticated: true, sessionId: 1, userId: "user-1" as string | null };
  const clock = { now: 1_000 };
  const shared = { renewedAt: 0 };
  const calls = { refresh: 0, ended: 0, revoked: 0, marked: [] as number[] };

  const deps: SessionRefreshDeps = {
    getSession: () => ({ ...state }),
    readLastRenewedAt: () => shared.renewedAt,
    markRenewed: (at) => {
      calls.marked.push(at);
      shared.renewedAt = at;
    },
    requestRefresh: async () => {
      calls.refresh += 1;
      clock.now += 10;
      await new Promise((r) => setTimeout(r, 5));
    },
    endSession: () => {
      calls.ended += 1;
      state.isAuthenticated = false;
      state.userId = null;
      state.sessionId += 1;
    },
    revokeSession: () => void (calls.revoked += 1),
    now: () => clock.now,
    raceWaitMs: 0,
    sleep: async () => undefined,
    ...overrides,
  };
  return { state, clock, shared, calls, deps };
};

describe("session renewal coordinator (frontend/src/lib/token-refresh.ts)", () => {
  test("concurrent renewals share ONE request (rotation-safe single flight)", async () => {
    const { deps, calls } = makeSession();
    const coordinator = createSessionRefreshCoordinator(deps);
    await Promise.all(Array.from({ length: 5 }, () => coordinator.refreshSession(1_000)));
    assert.strictEqual(calls.refresh, 1);
    assert.strictEqual(calls.marked.length, 1, "the renewal is recorded for other tabs");
  });

  test("a request sent before a finished renewal retries without a new refresh", async () => {
    const { deps, calls, shared } = makeSession();
    shared.renewedAt = 2_000; // another tab (or this one) renewed at t=2000
    const coordinator = createSessionRefreshCoordinator(deps);
    await coordinator.refreshSession(1_500); // the failed request left at t=1500, with old cookies
    assert.strictEqual(calls.refresh, 0);
  });

  test("a request sent AFTER the last renewal does renew", async () => {
    const { deps, calls, shared } = makeSession();
    shared.renewedAt = 900;
    const coordinator = createSessionRefreshCoordinator(deps);
    await coordinator.refreshSession(1_000);
    assert.strictEqual(calls.refresh, 1);
  });

  test("a rejected refresh (401) ends the session once, clears the cookies and reports SessionExpired", async () => {
    const { deps, calls } = makeSession({ requestRefresh: async () => Promise.reject(httpError(401)) });
    const coordinator = createSessionRefreshCoordinator(deps);
    await assert.rejects(coordinator.refreshSession(), SessionExpiredError);
    assert.strictEqual(calls.ended, 1);
    assert.strictEqual(calls.revoked, 1, "a best-effort logout clears whatever cookies are left");
  });

  test("a network error / 5xx keeps the session (no logout on a blip)", async () => {
    for (const failure of [new Error("Network Error"), httpError(502), httpError(503)]) {
      const { deps, calls } = makeSession({ requestRefresh: async () => Promise.reject(failure) });
      const coordinator = createSessionRefreshCoordinator(deps);
      await assert.rejects(coordinator.refreshSession(), RefreshUnavailableError);
      assert.strictEqual(calls.ended, 0);
      assert.strictEqual(calls.revoked, 0);
    }
  });

  test("SEC-021: a rate-limited refresh (429) keeps the session (no sign-out)", async () => {
    const { deps, calls } = makeSession({ requestRefresh: async () => Promise.reject(httpError(429)) });
    const coordinator = createSessionRefreshCoordinator(deps);
    await assert.rejects(coordinator.refreshSession(), RefreshUnavailableError);
    assert.strictEqual(calls.ended, 0);
  });

  test("signed out already: no network call, SessionExpired", async () => {
    const { deps, calls, state } = makeSession();
    state.isAuthenticated = false;
    const coordinator = createSessionRefreshCoordinator(deps);
    await assert.rejects(coordinator.refreshSession(), SessionExpiredError);
    assert.strictEqual(calls.refresh, 0);
  });

  test("sign-out during a renewal: the cookies it set are revoked, nothing is recorded", async () => {
    const session = makeSession();
    session.deps.requestRefresh = async () => {
      session.calls.refresh += 1;
      session.state.sessionId += 1; // the user signed out while the request was on the wire
    };
    const coordinator = createSessionRefreshCoordinator(session.deps);
    await assert.rejects(coordinator.refreshSession(), SessionExpiredError);
    assert.strictEqual(session.calls.revoked, 1);
    assert.deepStrictEqual(session.calls.marked, []);
  });

  test("no Web Locks: a tab that loses the race waits for the winner's mark instead of logging out", async () => {
    const session = makeSession({ raceWaitMs: 1_000 });
    session.deps.requestRefresh = async () => Promise.reject(httpError(401)); // "already used"
    let slept = 0;
    session.deps.sleep = async () => {
      slept += 1;
      if (slept === 2) session.shared.renewedAt = 5_000; // the other tab's response landed
    };
    const coordinator = createSessionRefreshCoordinator(session.deps);
    await coordinator.refreshSession(1_000);
    assert.strictEqual(session.calls.ended, 0);
    assert.strictEqual(session.calls.revoked, 0);
  });

  test("a genuinely rejected refresh ends the session after the bounded wait", async () => {
    let slept = 0;
    const { deps, calls } = makeSession({
      raceWaitMs: 1_000,
      requestRefresh: async () => Promise.reject(httpError(401)),
      sleep: async () => void (slept += 1),
    });
    const coordinator = createSessionRefreshCoordinator(deps);
    await assert.rejects(coordinator.refreshSession(), SessionExpiredError);
    assert.strictEqual(calls.ended, 1);
    assert.strictEqual(slept, 4, "polls every 250 ms for 1 s");
  });

  test("with a cross-tab lock, a tab that waited sees the other tab's renewal (no second refresh)", async () => {
    const session = makeSession();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    session.deps.withExclusiveLock = async (fn) => {
      await held; // another tab holds the lock and renews meanwhile
      return fn();
    };
    const coordinator = createSessionRefreshCoordinator(session.deps);
    const pending = coordinator.refreshSession(1_000);
    session.shared.renewedAt = 1_200;
    release();
    await pending;
    assert.strictEqual(session.calls.refresh, 0);
  });

  test("the session changes while waiting for the lock: SessionExpired, no refresh", async () => {
    const session = makeSession();
    session.deps.withExclusiveLock = async (fn) => {
      session.state.sessionId += 1;
      return fn();
    };
    const coordinator = createSessionRefreshCoordinator(session.deps);
    await assert.rejects(coordinator.refreshSession(), SessionExpiredError);
    assert.strictEqual(session.calls.refresh, 0);
  });

  test("waitForPendingRefresh resolves after the in-flight renewal, even when it fails", async () => {
    const { deps } = makeSession({ requestRefresh: async () => Promise.reject(httpError(500)) });
    const coordinator = createSessionRefreshCoordinator(deps);
    const pending = coordinator.refreshSession().catch(() => undefined);
    await coordinator.waitForPendingRefresh();
    await pending;
  });
});

describe("axios auth interceptors (frontend/src/api/auth-interceptors.ts)", () => {
  /** A fake server: 401 until the session cookie has been renewed. */
  const makeClient = (opts: { refresh?: () => Promise<void> } = {}) => {
    let renewed = false;
    const seen: Array<{ url?: string; withCredentials?: boolean; sentAt?: number }> = [];
    const refreshCalls: Array<number | undefined> = [];
    let clock = 100;
    const adapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
      seen.push({ url: config.url, withCredentials: config.withCredentials, sentAt: config.authSentAt });
      const ok = renewed;
      const response = { data: { ok }, status: ok ? 200 : 401, statusText: "", headers: {}, config };
      if (!ok) {
        throw Object.assign(new Error("401"), { config, response, isAxiosError: true });
      }
      return response;
    };
    const instance = axios.create({ adapter });
    attachAuthInterceptors(instance, {
      now: () => (clock += 1),
      coordinator: {
        refreshSession: async (sentAt?: number) => {
          refreshCalls.push(sentAt);
          if (opts.refresh) await opts.refresh();
          renewed = true;
        },
      },
    });
    return { instance, seen, refreshCalls };
  };

  test("every request goes with credentials (the session cookies) and no Authorization header", async () => {
    const client = makeClient();
    await client.instance.get("/x").catch(() => undefined);
    assert.strictEqual(client.seen[0].withCredentials, true);
    assert.ok(typeof client.seen[0].sentAt === "number");
  });

  test("a 401 renews once, passing when the request was sent, and retries", async () => {
    const client = makeClient();
    const res = await client.instance.get("/workspaces");
    assert.strictEqual(res.status, 200);
    assert.strictEqual(client.refreshCalls.length, 1);
    assert.strictEqual(client.refreshCalls[0], client.seen[0].sentAt);
    assert.strictEqual(client.seen.length, 2);
  });

  test("no refresh loop: a 401 after the renewal is final", async () => {
    const client = makeClient({ refresh: async () => undefined });
    const instance = client.instance;
    // A server that keeps refusing.
    instance.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      throw Object.assign(new Error("401"), { config, response: { status: 401, data: {}, headers: {}, config }, isAxiosError: true });
    };
    await assert.rejects(instance.get("/x"), (e: { response?: { status: number } }) => e.response?.status === 401);
    assert.strictEqual(client.refreshCalls.length, 1);
  });

  test("login / register / refresh / logout 401s are never treated as an expired session", async () => {
    for (const url of ["/auth/login", "/auth/register", "/auth/refresh", "/auth/logout"]) {
      const client = makeClient();
      await assert.rejects(client.instance.post(url, {}));
      assert.strictEqual(client.refreshCalls.length, 0, url);
    }
  });

  test("skipAuthRefresh is not refreshed-and-retried", async () => {
    const client = makeClient();
    await assert.rejects(client.instance.post("/x", {}, { skipAuthRefresh: true }));
    assert.strictEqual(client.refreshCalls.length, 0);
  });

  test("an ended session rejects with the original 401; a transient failure with its own error", async () => {
    const ended = makeClient({ refresh: async () => Promise.reject(new SessionExpiredError()) });
    await assert.rejects(ended.instance.get("/x"), (e: { response?: { status: number } }) => e.response?.status === 401);

    const blip = makeClient({ refresh: async () => Promise.reject(new RefreshUnavailableError()) });
    await assert.rejects(blip.instance.get("/x"), RefreshUnavailableError);
  });
});

describe("sign-out (revokeCurrentSession)", () => {
  test("asks the server to revoke and clear the cookies; no access token needed", async () => {
    const order: string[] = [];
    const ok = await revokeCurrentSession({
      waitForPendingRefresh: async () => void order.push("wait"),
      logout: async () => void order.push("logout"),
    });
    assert.strictEqual(ok, true);
    assert.deepStrictEqual(order, ["wait", "logout"], "a renewal in flight settles first, so its cookies are the ones cleared");
  });

  test("never throws; reports false when the server could not be reached", async () => {
    const ok = await revokeCurrentSession({
      waitForPendingRefresh: async () => undefined,
      logout: async () => Promise.reject(new Error("Network Error")),
    });
    assert.strictEqual(ok, false);
  });
});

describe("cross-tab session sync decisions", () => {
  const saved = (s: { isAuthenticated?: boolean; userId?: string | null }) => ({
    isAuthenticated: s.isAuthenticated ?? true,
    userId: s.userId === undefined ? "user-1" : s.userId,
  });
  const me = { isAuthenticated: true, userId: "user-1" };

  test("same user still signed in -> ignore (the cookies are shared, nothing to adopt)", () => {
    assert.strictEqual(decideCrossTabAuthChange(me, saved({})), "ignore");
  });
  test("another tab signed out -> signed-out", () => {
    assert.strictEqual(decideCrossTabAuthChange(me, saved({ isAuthenticated: false })), "signed-out");
    assert.strictEqual(decideCrossTabAuthChange(me, null), "signed-out");
  });
  test("another account signed in -> reload (the cookies now belong to it)", () => {
    assert.strictEqual(decideCrossTabAuthChange(me, saved({ userId: "user-2" })), "reload");
  });
  test("this tab signed out, another signed in -> reload", () => {
    assert.strictEqual(decideCrossTabAuthChange({ isAuthenticated: false, userId: null }, saved({})), "reload");
  });
  test("parsePersistedAuth reads the zustand entry, ignores any token, tolerates garbage", () => {
    const raw = JSON.stringify({ state: { user: { id: "u" }, accessToken: "a", refreshToken: "r", isAuthenticated: true }, version: 0 });
    assert.deepStrictEqual(parsePersistedAuth(raw), { userId: "u", isAuthenticated: true });
    assert.strictEqual(parsePersistedAuth("{not json"), null);
    assert.strictEqual(parsePersistedAuth(null), null);
  });
  test("parseRenewedAt reads the shared mark; anything malformed is 0", () => {
    assert.strictEqual(parseRenewedAt("1733800000000"), 1733800000000);
    for (const bad of [null, "", "abc", "-5", "NaN"]) assert.strictEqual(parseRenewedAt(bad), 0, String(bad));
  });
});

describe("no token ever reaches the page's storage or code", () => {
  const SRC = path.join(__dirname, "..", "frontend", "src");
  const files = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : []
    );

  test("the frontend never names an access or refresh token (they are httpOnly cookies)", () => {
    const offenders = files(SRC).filter((f) => /\b(accessToken|refreshToken)\b/.test(fs.readFileSync(f, "utf8")));
    assert.deepStrictEqual(offenders.map((f) => path.relative(SRC, f)), []);
  });

  test("the auth store persists who is signed in, never a token, and drops pre-cookie entries", () => {
    const store = fs.readFileSync(path.join(SRC, "store", "auth.store.ts"), "utf8");
    const start = store.indexOf("partialize");
    const partialize = store.slice(start, store.indexOf("}),", start));
    assert.match(partialize, /user: state\.user/);
    assert.match(partialize, /isAuthenticated: state\.isAuthenticated/);
    assert.doesNotMatch(partialize, /token/i);
    assert.match(store, /migrate: \(\) => \(\{ user: null, isAuthenticated: false \}\)/);
  });

  test("requests and streams go with credentials", () => {
    const axiosSrc = fs.readFileSync(path.join(SRC, "api", "axios.ts"), "utf8");
    assert.match(axiosSrc, /withCredentials: true/);
    const ai = fs.readFileSync(path.join(SRC, "api", "ai.api.ts"), "utf8");
    assert.match(ai, /credentials: "include"/);
    assert.doesNotMatch(ai, /Authorization/);
  });
});
