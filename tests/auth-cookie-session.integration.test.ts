import assert from "node:assert";
import crypto from "node:crypto";
import http from "node:http";
import { test, before, after, beforeEach } from "node:test";
import { infraDescribe } from "./helpers/infra";
import { setTestSecrets, listen } from "./helpers/test-env";
import { connectTestDatabase, mongoSkip } from "./helpers/test-mongo";
import { startGateway, startUpstreams } from "./helpers/gateway";

/*
 * httpOnly-cookie sessions, end to end through the REAL gateway and the REAL
 * auth-service (disposable MongoDB): sign-in, registration and renewal set
 * the tokens as httpOnly cookies and never put them in a body; the gateway
 * turns the access cookie into a Bearer header, forwards cookies only to
 * auth-service, and refuses cross-site writes; sign-out needs no access
 * token, revokes the refresh cookie and clears both. Other upstreams are
 * stubs; Redis is a closed port (the limiters fail open).
 */

setTestSecrets();
process.env.REDIS_URL = "redis://127.0.0.1:6599";
delete process.env.CORS_ORIGIN; // loopback default: http://localhost:<any port> is allowed
delete process.env.TRUST_PROXY;
delete process.env.AUTH_COOKIE_SECURE;
delete process.env.AUTH_COOKIE_SAMESITE;
process.env.NODE_ENV = "test";

const APP_ORIGIN = "http://localhost:5173";

let db: { cleanup: () => Promise<void> } | undefined;
let authServer: { url: string; close: () => Promise<void> } | undefined;
let upstreams: Awaited<ReturnType<typeof startUpstreams>> | undefined;
let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;

before(async () => {
  if (mongoSkip) return;
  db = await connectTestDatabase("authcookie");
  const { default: authApp } = await import("../services/auth-service/src/app");
  const { RefreshToken } = await import("../services/auth-service/src/models/RefreshToken");
  await RefreshToken.init();
  authServer = await listen(authApp);
  upstreams = await startUpstreams();
  upstreams.applyEnv();
  process.env.AUTH_SERVICE_URL = authServer.url; // the real auth-service
  gateway = await startGateway();
});

after(async () => {
  await gateway?.close();
  await upstreams?.close();
  await authServer?.close();
  await db?.cleanup();
});

beforeEach(() => upstreams?.reset());

type Reply = { status: number; headers: http.IncomingHttpHeaders; json: any };

const send = (method: string, path: string, opts: { headers?: Record<string, string>; body?: unknown } = {}): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: gateway!.port,
        method,
        path,
        agent: false,
        headers: {
          ...(body !== undefined ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)) } : {}),
          ...opts.headers,
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          let json: any = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = text;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, json });
        });
      }
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });

/** name -> { value, attrs (lower-cased attribute names -> value or true) } */
const cookiesOf = (reply: Reply) => {
  const out = new Map<string, { value: string; attrs: Record<string, string | true> }>();
  for (const line of reply.headers["set-cookie"] ?? []) {
    const [pair, ...attrParts] = line.split(";").map((p) => p.trim());
    const eq = pair.indexOf("=");
    const attrs: Record<string, string | true> = {};
    for (const part of attrParts) {
      const i = part.indexOf("=");
      if (i === -1) attrs[part.toLowerCase()] = true;
      else attrs[part.slice(0, i).toLowerCase()] = part.slice(i + 1);
    }
    out.set(pair.slice(0, eq), { value: decodeURIComponent(pair.slice(eq + 1)), attrs });
  }
  return out;
};

const cookieHeader = (jar: Record<string, string>) =>
  Object.entries(jar)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("; ");

const signUp = async () => {
  const email = `cookie-${crypto.randomBytes(5).toString("hex")}@example.test`;
  const reply = await send("POST", "/api/auth/register", {
    headers: { Origin: APP_ORIGIN },
    body: { name: "Cookie User", email, password: "password123" },
  });
  assert.strictEqual(reply.status, 201, JSON.stringify(reply.json));
  const cookies = cookiesOf(reply);
  return {
    email,
    reply,
    access: cookies.get("rm_access")!.value,
    refresh: cookies.get("rm_refresh")!.value,
  };
};

const noTokenIn = (body: unknown) => {
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /accessToken|refreshToken|eyJ/, "a token leaked into a response body");
};

infraDescribe("httpOnly-cookie sessions through the gateway (real auth-service, MongoDB)", mongoSkip, () => {
  test("registration and sign-in set two httpOnly cookies and return only the user", async () => {
    const { email, reply } = await signUp();
    noTokenIn(reply.json);
    assert.strictEqual(reply.json.data.user.email, email);

    const login = await send("POST", "/api/auth/login", { headers: { Origin: APP_ORIGIN }, body: { email, password: "password123" } });
    assert.strictEqual(login.status, 200);
    noTokenIn(login.json);
    const cookies = cookiesOf(login);

    const access = cookies.get("rm_access")!;
    assert.ok(access, "rm_access set");
    assert.strictEqual(access.attrs.httponly, true);
    assert.strictEqual(String(access.attrs.samesite).toLowerCase(), "lax");
    assert.strictEqual(access.attrs.path, "/");
    assert.strictEqual(access.attrs.secure, undefined, "not Secure outside production by default");
    assert.strictEqual(access.attrs.domain, undefined, "bound to the gateway host, no Domain");
    const accessAge = Number(access.attrs["max-age"]);
    assert.ok(accessAge > 280 && accessAge <= 300, `access cookie lives as long as the token (${accessAge})`);

    const refresh = cookies.get("rm_refresh")!;
    assert.ok(refresh, "rm_refresh set");
    assert.strictEqual(refresh.attrs.httponly, true);
    assert.strictEqual(refresh.attrs.path, "/api/auth", "sent only to refresh and sign-out");
    const refreshAge = Number(refresh.attrs["max-age"]);
    assert.ok(refreshAge > 7 * 86400 - 60 && refreshAge <= 7 * 86400, `refresh cookie lives 7 days (${refreshAge})`);
  });

  test("the access cookie alone authenticates (the gateway turns it into a Bearer header)", async () => {
    const { email, access } = await signUp();
    const me = await send("GET", "/api/auth/me", { headers: { Origin: APP_ORIGIN, Cookie: cookieHeader({ rm_access: access }) } });
    assert.strictEqual(me.status, 200, JSON.stringify(me.json));
    assert.strictEqual(me.json.data.email, email);

    const none = await send("GET", "/api/auth/me", { headers: { Origin: APP_ORIGIN } });
    assert.strictEqual(none.status, 401);
  });

  test("other services get the token as a Bearer header and never see a cookie", async () => {
    const { access, refresh } = await signUp();
    const res = await send("GET", "/api/workspaces", {
      headers: { Origin: APP_ORIGIN, Cookie: cookieHeader({ rm_access: access, rm_refresh: refresh, other: "x" }) },
    });
    assert.strictEqual(res.status, 200);
    const seen = upstreams!.hits.at(-1)!.headers!;
    assert.strictEqual(seen.authorization, `Bearer ${access}`);
    assert.strictEqual(seen.cookie, undefined, "cookies are forwarded to auth-service only");
  });

  test("an explicit Authorization header wins over the cookie (API clients)", async () => {
    const { access } = await signUp();
    const other = await signUp();
    await send("GET", "/api/workspaces", {
      headers: { Authorization: `Bearer ${other.access}`, Cookie: cookieHeader({ rm_access: access }) },
    });
    assert.strictEqual(upstreams!.hits.at(-1)!.headers!.authorization, `Bearer ${other.access}`);
  });

  test("refresh reads the refresh cookie, rotates both cookies and returns no token", async () => {
    const { refresh } = await signUp();
    const res = await send("POST", "/api/auth/refresh", { headers: { Origin: APP_ORIGIN, Cookie: cookieHeader({ rm_refresh: refresh }) } });
    assert.strictEqual(res.status, 200, JSON.stringify(res.json));
    noTokenIn(res.json);
    const cookies = cookiesOf(res);
    assert.ok(cookies.get("rm_access")?.value);
    assert.ok(cookies.get("rm_refresh")?.value);
    assert.notStrictEqual(cookies.get("rm_refresh")!.value, refresh, "rotated");

    // The rotated refresh cookie works once more.
    const again = await send("POST", "/api/auth/refresh", {
      headers: { Origin: APP_ORIGIN, Cookie: cookieHeader({ rm_refresh: cookies.get("rm_refresh")!.value }) },
    });
    assert.strictEqual(again.status, 200);
  });

  test("a failed refresh answers 401 and leaves the cookies alone (a racing tab's new cookies survive)", async () => {
    const noCookie = await send("POST", "/api/auth/refresh", { headers: { Origin: APP_ORIGIN } });
    assert.strictEqual(noCookie.status, 401);
    assert.strictEqual(noCookie.headers["set-cookie"], undefined);

    const { refresh } = await signUp();
    await send("POST", "/api/auth/refresh", { headers: { Origin: APP_ORIGIN, Cookie: cookieHeader({ rm_refresh: refresh }) } });
    const raced = await send("POST", "/api/auth/refresh", { headers: { Origin: APP_ORIGIN, Cookie: cookieHeader({ rm_refresh: refresh }) } });
    assert.strictEqual(raced.status, 401, "already used (inside the grace window)");
    assert.strictEqual(raced.headers["set-cookie"], undefined);
  });

  test("sign-out needs no access token: it revokes the refresh cookie and clears both cookies", async () => {
    const { refresh } = await signUp();
    const out = await send("POST", "/api/auth/logout", { headers: { Origin: APP_ORIGIN, Cookie: cookieHeader({ rm_refresh: refresh }) } });
    assert.strictEqual(out.status, 200, JSON.stringify(out.json));
    const cleared = cookiesOf(out);
    for (const name of ["rm_access", "rm_refresh"]) {
      const c = cleared.get(name);
      assert.ok(c, `${name} cleared`);
      assert.strictEqual(c!.value, "");
      assert.ok(new Date(String(c!.attrs.expires)).getTime() < Date.now(), `${name} expires in the past`);
    }
    assert.strictEqual(cleared.get("rm_refresh")!.attrs.path, "/api/auth", "cleared with the same path it was set with");

    const reuse = await send("POST", "/api/auth/refresh", { headers: { Origin: APP_ORIGIN, Cookie: cookieHeader({ rm_refresh: refresh }) } });
    assert.strictEqual(reuse.status, 401, "the revoked refresh token is dead");
  });

  test("sign-out without any cookie still answers 200 and clears", async () => {
    const out = await send("POST", "/api/auth/logout", { headers: { Origin: APP_ORIGIN } });
    assert.strictEqual(out.status, 200);
    assert.ok(cookiesOf(out).has("rm_access"));
  });

  test("CORS lets the allowed app send credentials; a foreign origin gets nothing", async () => {
    const ok = await send("GET", "/health", { headers: { Origin: APP_ORIGIN } });
    assert.strictEqual(ok.headers["access-control-allow-origin"], APP_ORIGIN);
    assert.strictEqual(ok.headers["access-control-allow-credentials"], "true");
    const foreign = await send("GET", "/health", { headers: { Origin: "https://evil.example" } });
    assert.strictEqual(foreign.headers["access-control-allow-origin"], undefined);
  });

  test("CSRF: a write from a foreign origin is refused before any service sees it", async () => {
    const { email, access, refresh } = await signUp();
    const jar = cookieHeader({ rm_access: access, rm_refresh: refresh });
    for (const [method, path] of [
      ["POST", "/api/auth/login"],
      ["POST", "/api/auth/refresh"],
      ["POST", "/api/auth/logout"],
      ["POST", "/api/workspaces"],
      ["PATCH", "/api/tasks/x"],
      ["DELETE", "/api/documents/x"],
    ] as const) {
      upstreams!.reset();
      const res = await send(method, path, {
        headers: { Origin: "https://evil.example", Cookie: jar },
        body: { email, password: "password123" },
      });
      assert.strictEqual(res.status, 403, `${method} ${path}`);
      assert.strictEqual(upstreams!.hits.length, 0, `${method} ${path} reached a service`);
    }
    // The session is untouched: the refused refresh/logout did nothing.
    const still = await send("POST", "/api/auth/refresh", { headers: { Origin: APP_ORIGIN, Cookie: cookieHeader({ rm_refresh: refresh }) } });
    assert.strictEqual(still.status, 200);
  });

  test("CSRF: a cookie-carrying write without Origin needs an allowed Referer", async () => {
    const { access } = await signUp();
    const jar = cookieHeader({ rm_access: access });
    const bare = await send("POST", "/api/workspaces", { headers: { Cookie: jar }, body: {} });
    assert.strictEqual(bare.status, 403);
    const foreignReferer = await send("POST", "/api/workspaces", { headers: { Cookie: jar, Referer: "https://evil.example/page" }, body: {} });
    assert.strictEqual(foreignReferer.status, 403);
    const ownReferer = await send("POST", "/api/workspaces", { headers: { Cookie: jar, Referer: `${APP_ORIGIN}/dashboard` }, body: {} });
    assert.strictEqual(ownReferer.status, 200);
  });

  test("CSRF guard leaves reads and cookie-less API clients alone", async () => {
    const { access } = await signUp();
    const read = await send("GET", "/api/workspaces", { headers: { Origin: "https://evil.example", Cookie: cookieHeader({ rm_access: access }) } });
    assert.strictEqual(read.status, 200, "a read changes nothing (and CORS keeps its answer from the other site)");
    const apiClient = await send("POST", "/api/workspaces", { headers: { Authorization: `Bearer ${access}` }, body: {} });
    assert.strictEqual(apiClient.status, 200, "no Origin, no cookie: a Bearer client is not a CSRF vector");
  });
});
