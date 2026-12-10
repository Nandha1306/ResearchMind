import assert from "node:assert";
import { describe, test } from "node:test";
import { setTestSecrets } from "./helpers/test-env";
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
  hasSessionCookie,
  readCookie,
} from "../packages/shared/auth/auth-cookies";

/*
 * httpOnly-cookie sessions: the shared cookie reader and auth-service's
 * cookie settings (AUTH_COOKIE_SECURE / AUTH_COOKIE_SAMESITE). Pure units; the
 * end-to-end behaviour is in auth-cookie-session.integration.test.ts.
 */

setTestSecrets();

describe("readCookie (packages/shared/auth/auth-cookies.ts)", () => {
  test("names and paths", () => {
    assert.strictEqual(ACCESS_COOKIE, "rm_access");
    assert.strictEqual(REFRESH_COOKIE, "rm_refresh");
    assert.strictEqual(REFRESH_COOKIE_PATH, "/api/auth", "matches the gateway's auth prefix");
  });

  test("finds a cookie among others, trims, decodes and unquotes", () => {
    const header = 'theme=dark; rm_access=a.b.c ;rm_refresh="x%20y"; other=1';
    assert.strictEqual(readCookie(header, "rm_access"), "a.b.c");
    assert.strictEqual(readCookie(header, "rm_refresh"), "x y");
    assert.strictEqual(readCookie(header, "theme"), "dark");
  });

  test("the first occurrence wins (the most specific path comes first)", () => {
    assert.strictEqual(readCookie("rm_refresh=new; rm_refresh=old", "rm_refresh"), "new");
  });

  test("missing, empty, malformed or oversized input gives null, never throws", () => {
    assert.strictEqual(readCookie(undefined, "rm_access"), null);
    assert.strictEqual(readCookie("", "rm_access"), null);
    assert.strictEqual(readCookie("rm_access=", "rm_access"), null);
    assert.strictEqual(readCookie("rm_access", "rm_access"), null);
    assert.strictEqual(readCookie("rm_access=%E0%A4%A", "rm_access"), null, "bad escape");
    assert.strictEqual(readCookie("xrm_access=1", "rm_access"), null, "no prefix match");
    assert.strictEqual(readCookie(`rm_access=${"a".repeat(20_000)}`, "rm_access"), null);
    assert.strictEqual(readCookie(42, "rm_access"), null);
  });

  test("an array header (duplicated Cookie lines) is joined", () => {
    assert.strictEqual(readCookie(["a=1", "rm_access=t"], "rm_access"), "t");
  });

  test("hasSessionCookie sees either cookie", () => {
    assert.strictEqual(hasSessionCookie("rm_access=t"), true);
    assert.strictEqual(hasSessionCookie("rm_refresh=t"), true);
    assert.strictEqual(hasSessionCookie("theme=dark"), false);
    assert.strictEqual(hasSessionCookie(undefined), false);
  });
});

describe("auth-service cookie settings (config/auth-cookies.ts)", () => {
  const load = () => import("../services/auth-service/src/config/auth-cookies");

  test("defaults: Lax; Secure only in production", async () => {
    const { readAuthCookieSettings } = await load();
    assert.deepStrictEqual(readAuthCookieSettings({}), { ok: true, settings: { secure: false, sameSite: "lax" } });
    assert.deepStrictEqual(readAuthCookieSettings({ NODE_ENV: "production" }), {
      ok: true,
      settings: { secure: true, sameSite: "lax" },
    });
  });

  test("explicit values, case- and space-insensitive", async () => {
    const { readAuthCookieSettings } = await load();
    assert.deepStrictEqual(readAuthCookieSettings({ AUTH_COOKIE_SECURE: " TRUE ", AUTH_COOKIE_SAMESITE: "Strict" }), {
      ok: true,
      settings: { secure: true, sameSite: "strict" },
    });
    assert.deepStrictEqual(readAuthCookieSettings({ NODE_ENV: "production", AUTH_COOKIE_SECURE: "false" }), {
      ok: true,
      settings: { secure: false, sameSite: "lax" },
    });
    assert.deepStrictEqual(readAuthCookieSettings({ AUTH_COOKIE_SECURE: "true", AUTH_COOKIE_SAMESITE: "none" }), {
      ok: true,
      settings: { secure: true, sameSite: "none" },
    });
  });

  test("invalid values are refused with the variable name only", async () => {
    const { readAuthCookieSettings } = await load();
    for (const [env, variable] of [
      [{ AUTH_COOKIE_SECURE: "yes" }, "AUTH_COOKIE_SECURE"],
      [{ AUTH_COOKIE_SAMESITE: "loose" }, "AUTH_COOKIE_SAMESITE"],
      [{ AUTH_COOKIE_SAMESITE: "none" }, "AUTH_COOKIE_SAMESITE"],
    ] as const) {
      const result = readAuthCookieSettings(env);
      assert.strictEqual(result.ok, false);
      if (!result.ok) {
        assert.match(result.message, new RegExp(variable));
        for (const value of Object.values(env)) assert.ok(!result.message.includes(`"${value}"`) || value === "none");
      }
    }
  });

  test("SameSite=None without Secure is refused (browsers would drop the cookie)", async () => {
    const { readAuthCookieSettings } = await load();
    const result = readAuthCookieSettings({ AUTH_COOKIE_SAMESITE: "none", AUTH_COOKIE_SECURE: "false" });
    assert.strictEqual(result.ok, false);
    if (!result.ok) assert.match(result.message, /requires AUTH_COOKIE_SECURE=true/);
  });
});
