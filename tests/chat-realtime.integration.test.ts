import assert from "node:assert";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { test, before, after, beforeEach, afterEach } from "node:test";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { setTestSecrets } from "./helpers/test-env";
import { infraDescribe } from "./helpers/infra";
import { mongoSkip, connectTestDatabase } from "./helpers/test-mongo";

/*
 * Phase 7, PR 2: chat live updates over Socket.IO (real chat-service app +
 * real MongoDB + the real gateway WebSocket proxy). workspace-service is a
 * local stub driven by the caller's JWT; the first member of a workspace is
 * its owner, and MEMBERS can change mid-test (a removed member).
 *
 * Covers: handshake auth, joining (membership, isolation, order), every
 * pushed event after a REST write (and nothing for other channels or
 * workspaces), typing throttle, presence across tabs, a removed member's
 * sockets dropped by the internal route, token expiry, the per-user socket
 * cap and per-socket event limit, and the gateway proxy (path, Origin,
 * stripped headers, closing sockets on shutdown).
 */

setTestSecrets();
process.env.REDIS_URL = "redis://127.0.0.1:6599"; // closed port: gateway limiters fail open
delete process.env.CORS_ORIGIN; // gateway default: loopback origins only

const id = () => new mongoose.Types.ObjectId().toString();
const WS_A = id();
const WS_B = id();
const ALICE = id(); // owner of WS_A
const BOB = id(); // member of WS_A
const MALLORY = id(); // owner of WS_B only
const initialMembers = () => ({ [WS_A]: [ALICE, BOB], [WS_B]: [MALLORY] });
let MEMBERS: Record<string, string[]> = initialMembers();

let db: Awaited<ReturnType<typeof connectTestDatabase>> | undefined;
let chatServer: http.Server;
let chatUrl = "";
let gatewayServer: http.Server;
let gatewayUrl = "";
let workspaceStub: http.Server;
let workspaceServiceDown = false;
let Channel: any;
let Message: any;
let realtime: typeof import("../services/chat-service/src/realtime/realtime");
let gatewayApp: typeof import("../services/api-gateway/src/app");
let rateLimit: typeof import("../services/api-gateway/src/middlewares/rate-limit.middleware");

const tokenFor = (userId: string, expiresIn: jwt.SignOptions["expiresIn"] = "5m") =>
  jwt.sign({ userId }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256", expiresIn });

const listenOn = async (server: http.Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const closeServer = (server?: http.Server) =>
  new Promise<void>((resolve) => {
    if (!server?.listening) return resolve();
    server.closeAllConnections?.();
    server.close(() => resolve());
  });

before(async () => {
  if (mongoSkip) return;

  workspaceStub = http.createServer((req, res) => {
    if (workspaceServiceDown) {
      res.statusCode = 503;
      return void res.end("{}");
    }
    let userId = "";
    try {
      userId = (jwt.verify(String(req.headers.authorization).replace(/^Bearer /, ""), process.env.JWT_ACCESS_SECRET!) as any)
        .userId;
    } catch {
      res.statusCode = 401;
      return void res.end("{}");
    }
    res.setHeader("Content-Type", "application/json");
    const membership = /^\/api\/workspaces\/([^/]+)\/membership$/.exec(req.url || "");
    if (membership) {
      const members = MEMBERS[membership[1]] ?? [];
      return void res.end(
        JSON.stringify({ success: true, data: { isMember: members.includes(userId), isOwner: members[0] === userId } })
      );
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ success: false }));
  });
  process.env.WORKSPACE_SERVICE_URL = await listenOn(workspaceStub);

  db = await connectTestDatabase("chat-realtime");
  ({ Channel } = await import("../services/chat-service/src/models/Channel"));
  ({ Message } = await import("../services/chat-service/src/models/Message"));
  await Channel.syncIndexes();
  await Message.syncIndexes();

  const { default: chatApp } = await import("../services/chat-service/src/app");
  realtime = await import("../services/chat-service/src/realtime/realtime");
  chatServer = http.createServer(chatApp);
  realtime.attachRealtime(chatServer);
  chatUrl = await listenOn(chatServer);

  process.env.CHAT_SERVICE_URL = chatUrl;
  gatewayApp = await import("../services/api-gateway/src/app");
  rateLimit = await import("../services/api-gateway/src/middlewares/rate-limit.middleware");
  gatewayServer = http.createServer(gatewayApp.default);
  gatewayServer.on("upgrade", gatewayApp.chatSocketUpgrade);
  gatewayUrl = await listenOn(gatewayServer);
});

after(async () => {
  gatewayApp?.chatSocketUpgrade.closeAll();
  realtime?.closeRealtime();
  await closeServer(gatewayServer);
  await closeServer(chatServer);
  await closeServer(workspaceStub);
  rateLimit?.rateLimitRedis.disconnect();
  await db?.cleanup();
});

const clients: ClientSocket[] = [];

beforeEach(async () => {
  MEMBERS = initialMembers();
  workspaceServiceDown = false;
  if (!mongoSkip) {
    await Channel.deleteMany({});
    await Message.deleteMany({});
  }
});

afterEach(async () => {
  for (const socket of clients.splice(0)) socket.disconnect();
  // Let the server see the disconnects (presence, per-user socket counts).
  await new Promise((resolve) => setTimeout(resolve, 50));
});

/* ----------------------------- helpers ----------------------------- */

const connect = (
  userId: string | null,
  { url = chatUrl, token, origin, cookie }: { url?: string; token?: string; origin?: string; cookie?: string } = {}
) =>
  new Promise<ClientSocket>((resolve, reject) => {
    // With a cookie the handshake sends no auth token, as the web app does.
    const authToken = cookie !== undefined ? undefined : token ?? (userId ? tokenFor(userId) : undefined);
    const headers: Record<string, string> = {};
    if (origin) headers.Origin = origin;
    if (cookie !== undefined) headers.Cookie = cookie;
    const socket = ioClient(url, {
      path: "/socket.io",
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
      timeout: 5000,
      auth: authToken !== undefined ? { token: authToken } : {},
      extraHeaders: Object.keys(headers).length > 0 ? headers : undefined,
    });
    clients.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (error) => reject(error));
  });

const ack = (socket: ClientSocket, event: string, payload?: unknown): Promise<any> =>
  socket.timeout(5000).emitWithAck(event, payload);

const waitFor = (socket: ClientSocket, event: string, ms = 3000) =>
  new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`no "${event}" within ${ms} ms`));
    }, ms);
    const onEvent = (payload: unknown) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, onEvent);
  });

/** Counts `event` on the socket for `ms`. */
const countEvents = (socket: ClientSocket, event: string, ms = 400) =>
  new Promise<number>((resolve) => {
    let count = 0;
    const onEvent = () => void (count += 1);
    socket.on(event, onEvent);
    setTimeout(() => {
      socket.off(event, onEvent);
      resolve(count);
    }, ms);
  });

const api = async (method: string, path: string, userId: string, body?: unknown) => {
  const res = await fetch(`${chatUrl}/api/chat${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokenFor(userId)}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

const generalOf = async (workspaceId: string, userId: string) => {
  const res = await api("GET", `/workspaces/${workspaceId}/channels`, userId);
  return res.body.data[0]._id as string;
};

let sendCounter = 0;
const send = (userId: string, channelId: string, body: string, clientMessageId = `rt-test-${++sendCounter}-${Date.now()}`) =>
  api("POST", `/workspaces/${WS_A}/channels/${channelId}/messages`, userId, { body, clientMessageId });

/** Connected, in the workspace and in the channel. */
const inChannel = async (userId: string, channelId: string, workspaceId = WS_A, options = {}) => {
  const socket = await connect(userId, options);
  assert.strictEqual((await ack(socket, "workspace:join", { workspaceId })).ok, true);
  assert.strictEqual((await ack(socket, "channel:join", { channelId })).ok, true);
  return socket;
};

const rawUpgrade = (port: number, path: string, headers: Record<string, string> = {}) =>
  new Promise<string>((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      const lines = [
        `GET ${path} HTTP/1.1`,
        "Host: 127.0.0.1",
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version: 13",
        ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
      ];
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk.toString();
      if (data.includes("\r\n")) {
        socket.destroy();
        resolve(data.split("\r\n")[0]);
      }
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(data.split("\r\n")[0] ?? ""));
  });

/* ------------------------------ tests ------------------------------ */

infraDescribe("Phase 7 PR 2: chat live updates (real MongoDB)", mongoSkip, () => {
  test("the handshake needs a valid, unexpired access token", async () => {
    await assert.rejects(connect(null), /Authentication required/);
    const forged = jwt.sign({ userId: ALICE }, "x".repeat(64), { algorithm: "HS256", expiresIn: "5m" });
    await assert.rejects(connect(null, { token: forged }), /Invalid or expired access token/);
    const expired = jwt.sign({ userId: ALICE, exp: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_ACCESS_SECRET!, {
      algorithm: "HS256",
    });
    await assert.rejects(connect(null, { token: expired }), /Invalid or expired access token/);
    const noUserId = jwt.sign({ sub: "x" }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256", expiresIn: "5m" });
    await assert.rejects(connect(null, { token: noUserId }), /Invalid or expired access token/);
    const socket = await connect(ALICE);
    assert.strictEqual(socket.connected, true);
  });

  test("joining a workspace checks membership live; joining a channel needs the workspace and its own channel", async () => {
    const generalA = await generalOf(WS_A, ALICE);
    const generalB = await generalOf(WS_B, MALLORY);
    const mallory = await connect(MALLORY);

    assert.deepStrictEqual(await ack(mallory, "workspace:join", { workspaceId: WS_A }), {
      ok: false,
      status: 403,
      error: "You are not a member of this workspace",
    });
    assert.strictEqual((await ack(mallory, "workspace:join", { workspaceId: "nope" })).status, 400);
    assert.strictEqual((await ack(mallory, "workspace:join", { workspaceId: WS_A, extra: 1 })).status, 400);
    assert.strictEqual((await ack(mallory, "channel:join", { channelId: generalB })).status, 409, "workspace first");

    const joined = await ack(mallory, "workspace:join", { workspaceId: WS_B });
    assert.deepStrictEqual(joined, { ok: true, data: { workspaceId: WS_B, online: [MALLORY] } });
    assert.deepStrictEqual(await ack(mallory, "channel:join", { channelId: generalA }), {
      ok: false,
      status: 404,
      error: "Channel not found",
    });
    assert.strictEqual((await ack(mallory, "channel:join", { channelId: id() })).status, 404);
    assert.deepStrictEqual(await ack(mallory, "channel:join", { channelId: generalB }), {
      ok: true,
      data: { channelId: generalB },
    });

    workspaceServiceDown = true;
    const alice = await connect(ALICE);
    assert.strictEqual((await ack(alice, "workspace:join", { workspaceId: WS_A })).status, 503);
  });

  test("every REST write is pushed to the channel, and to nobody else", async () => {
    const general = await generalOf(WS_A, ALICE);
    const random = (await api("POST", `/workspaces/${WS_A}/channels`, ALICE, { name: "random" })).body.data._id;
    const generalB = await generalOf(WS_B, MALLORY);

    const alice = await inChannel(ALICE, general);
    const bobElsewhere = await inChannel(BOB, random);
    const mallory = await inChannel(MALLORY, generalB, WS_B);
    const leaks = Promise.all(
      ["message:new", "message:updated", "message:deleted", "reaction:updated"].flatMap((event) => [
        countEvents(bobElsewhere, event, 1500),
        countEvents(mallory, event, 1500),
      ])
    );

    const arrived = waitFor(alice, "message:new");
    const sent = await send(BOB, general, "hello **team**", "rt-fixed-id-1");
    assert.strictEqual(sent.status, 201);
    const { message } = await arrived;
    assert.strictEqual(message._id, sent.body.data._id);
    assert.strictEqual(message.body, "hello **team**");
    assert.strictEqual(message.authorId, BOB);

    // A retried send (same clientMessageId) is not pushed again.
    const replays = countEvents(alice, "message:new", 400);
    assert.strictEqual((await send(BOB, general, "hello **team**", "rt-fixed-id-1")).status, 200);
    assert.strictEqual(await replays, 0);

    const updated = waitFor(alice, "message:updated");
    await api("PATCH", `/workspaces/${WS_A}/messages/${message._id}`, BOB, { body: "edited" });
    assert.strictEqual((await updated).message.body, "edited");

    const reacted = waitFor(alice, "reaction:updated");
    await api("POST", `/workspaces/${WS_A}/messages/${message._id}/reactions`, ALICE, { emoji: "👍" });
    assert.deepStrictEqual(await reacted, {
      _id: message._id,
      channelId: general,
      reactions: [{ emoji: "👍", userIds: [ALICE] }],
    });

    const deleted = waitFor(alice, "message:deleted");
    assert.strictEqual((await api("DELETE", `/workspaces/${WS_A}/messages/${message._id}`, BOB)).status, 204);
    const gone = (await deleted).message;
    assert.strictEqual(gone.body, "");
    assert.ok(gone.deletedAt);
    // Deleting again changes nothing and pushes nothing.
    const again = countEvents(alice, "message:deleted", 400);
    assert.strictEqual((await api("DELETE", `/workspaces/${WS_A}/messages/${message._id}`, BOB)).status, 204);
    assert.strictEqual(await again, 0);

    assert.deepStrictEqual(await leaks, [0, 0, 0, 0, 0, 0, 0, 0], "other channel / workspace received nothing");
  });

  test("channel changes are pushed to the whole workspace", async () => {
    const alice = await connect(ALICE);
    await ack(alice, "workspace:join", { workspaceId: WS_A });
    const mallory = await connect(MALLORY);
    await ack(mallory, "workspace:join", { workspaceId: WS_B });
    const leak = countEvents(mallory, "channel:created", 800);

    const created = waitFor(alice, "channel:created");
    const res = await api("POST", `/workspaces/${WS_A}/channels`, BOB, { name: "papers" });
    assert.strictEqual((await created).channel._id, res.body.data._id);

    const updated = waitFor(alice, "channel:updated");
    await api("PATCH", `/workspaces/${WS_A}/channels/${res.body.data._id}`, BOB, { archived: true });
    assert.ok((await updated).channel.archivedAt);
    assert.strictEqual(await leak, 0);
  });

  test("typing reaches the others in the channel, at most once per 2 s per socket, never the sender", async () => {
    const general = await generalOf(WS_A, ALICE);
    const random = (await api("POST", `/workspaces/${WS_A}/channels`, ALICE, { name: "random" })).body.data._id;
    const alice = await inChannel(ALICE, general);
    const bob = await inChannel(BOB, general);

    const seen = countEvents(alice, "typing", 600);
    const echoed = countEvents(bob, "typing", 600);
    const first = waitFor(alice, "typing");
    bob.emit("typing", { channelId: general });
    bob.emit("typing", { channelId: general });
    bob.emit("typing", { channelId: general });
    bob.emit("typing", { channelId: random }); // not the channel Bob is in: ignored
    assert.deepStrictEqual(await first, { channelId: general, userId: BOB });
    assert.strictEqual(await seen, 1);
    assert.strictEqual(await echoed, 0);
  });

  test("presence: online once per user however many tabs, offline after the last one closes", async () => {
    const alice = await connect(ALICE);
    assert.deepStrictEqual((await ack(alice, "workspace:join", { workspaceId: WS_A })).data.online, [ALICE]);

    const online = waitFor(alice, "presence");
    const bob1 = await connect(BOB);
    const joined = await ack(bob1, "workspace:join", { workspaceId: WS_A });
    assert.deepStrictEqual(joined.data.online, [ALICE, BOB].sort());
    assert.deepStrictEqual(await online, { workspaceId: WS_A, userId: BOB, online: true });

    const quiet = countEvents(alice, "presence", 500);
    const bob2 = await connect(BOB);
    await ack(bob2, "workspace:join", { workspaceId: WS_A });
    bob1.disconnect();
    assert.strictEqual(await quiet, 0, "second tab opening and first tab closing change nothing");

    const offline = waitFor(alice, "presence");
    bob2.disconnect();
    assert.deepStrictEqual(await offline, { workspaceId: WS_A, userId: BOB, online: false });
  });

  test("a removed member's sockets are dropped from the workspace by the internal route", async () => {
    const general = await generalOf(WS_A, ALICE);
    const alice = await inChannel(ALICE, general);
    const bob = await inChannel(BOB, general);
    const route = `${chatUrl}/internal/workspaces/${WS_A}/members/${BOB}/disconnect`;

    assert.strictEqual((await fetch(route, { method: "POST" })).status, 401);
    assert.strictEqual(
      (await fetch(route, { method: "POST", headers: { "x-internal-token": "wrong".repeat(10) } })).status,
      401
    );
    assert.strictEqual(
      (
        await fetch(`${chatUrl}/internal/workspaces/nope/members/${BOB}/disconnect`, {
          method: "POST",
          headers: { "x-internal-token": process.env.INTERNAL_SERVICE_TOKEN! },
        })
      ).status,
      400
    );

    MEMBERS[WS_A] = [ALICE];
    const removed = waitFor(bob, "workspace:removed");
    const offline = waitFor(alice, "presence");
    const res = await fetch(route, { method: "POST", headers: { "x-internal-token": process.env.INTERNAL_SERVICE_TOKEN! } });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual((await res.json()).data, { sockets: 1, groups: 0 });
    assert.deepStrictEqual(await removed, { workspaceId: WS_A });
    assert.deepStrictEqual(await offline, { workspaceId: WS_A, userId: BOB, online: false });

    const leak = countEvents(bob, "message:new", 600);
    const arrived = waitFor(alice, "message:new");
    await send(ALICE, general, "after the removal");
    await arrived;
    assert.strictEqual(await leak, 0, "the removed member receives nothing more");
    assert.strictEqual((await ack(bob, "workspace:join", { workspaceId: WS_A })).status, 403);
    assert.strictEqual((await ack(bob, "channel:join", { channelId: general })).status, 409);
  });

  test("when the access token expires the server says so and disconnects", async () => {
    const socket = await connect(null, { token: tokenFor(ALICE, "2s") });
    const expired = waitFor(socket, "session:expired", 4000);
    const disconnected = waitFor(socket, "disconnect", 4000);
    await expired;
    assert.strictEqual(await disconnected, "io server disconnect");
  });

  test("limits: 10 sockets per user, 30 client events per 10 s per socket", async () => {
    const heavy = id();
    MEMBERS[WS_A] = [ALICE, BOB, heavy];
    const sockets: ClientSocket[] = [];
    for (let i = 0; i < 10; i += 1) sockets.push(await connect(heavy));
    await assert.rejects(connect(heavy), /Too many open connections/);
    sockets[0].disconnect();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await connect(heavy); // a slot is free again

    const replies = await Promise.all(Array.from({ length: 31 }, () => ack(sockets[1], "channel:leave")));
    assert.strictEqual(replies.filter((reply) => reply.ok).length, 30);
    assert.deepStrictEqual(replies[30], { ok: false, status: 429, error: "Too many requests. Please slow down." });
  });

  test("payloads over 16 KB close the connection", async () => {
    const socket = await connect(ALICE);
    const closed = waitFor(socket, "disconnect");
    socket.emit("workspace:join", { workspaceId: WS_A, padding: "x".repeat(20_000) });
    assert.strictEqual(await closed, "transport close");
  });
});

infraDescribe("Phase 7 PR 2: gateway WebSocket proxy", mongoSkip, () => {
  test("a browser on an allowed origin gets live updates through the gateway", async () => {
    const general = await generalOf(WS_A, ALICE);
    const alice = await inChannel(ALICE, general, WS_A, { url: gatewayUrl, origin: "http://localhost:5173" });
    const arrived = waitFor(alice, "message:new");
    const sent = await send(BOB, general, "through the gateway");
    assert.strictEqual((await arrived).message._id, sent.body.data._id);
    // Without an Origin (not a browser) the token alone decides.
    await connect(ALICE, { url: gatewayUrl });
  });

  test("a disallowed Origin, another path or no token is refused", async () => {
    const port = Number(new URL(gatewayUrl).port);
    await assert.rejects(connect(ALICE, { url: gatewayUrl, origin: "https://evil.example" }));
    assert.match(
      await rawUpgrade(port, "/socket.io/?EIO=4&transport=websocket", { Origin: "https://evil.example" }),
      /^HTTP\/1\.1 403/
    );
    assert.match(await rawUpgrade(port, "/api/chat/socket.io/?EIO=4&transport=websocket"), /^HTTP\/1\.1 404/);
    assert.match(await rawUpgrade(port, "/socket.io/../x?EIO=4&transport=websocket"), /^HTTP\/1\.1 404/);
    await assert.rejects(connect(null, { url: gatewayUrl, origin: "http://localhost:5173" }), /Authentication required/);
  });

  test("internal and forwarding headers from the client never reach chat-service", async () => {
    const { createChatSocketUpgrade } = await import("../services/api-gateway/src/realtime/chat-socket-proxy");
    let seen: http.IncomingHttpHeaders | undefined;
    const upstream = http.createServer();
    upstream.on("upgrade", (req, socket) => {
      seen = req.headers;
      socket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
    });
    const upstreamUrl = await listenOn(upstream);
    const proxy = http.createServer();
    proxy.on(
      "upgrade",
      createChatSocketUpgrade({
        target: upstreamUrl,
        isAllowedOrigin: () => true,
        strippedHeaders: gatewayApp.CLIENT_HEADERS_NEVER_FORWARDED,
      })
    );
    const proxyUrl = await listenOn(proxy);
    try {
      await rawUpgrade(Number(new URL(proxyUrl).port), "/socket.io/?EIO=4&transport=websocket", {
        "X-Internal-Token": "client-chosen",
        "X-Forwarded-For": "10.0.0.1",
        Forwarded: "for=10.0.0.1",
      });
      assert.ok(seen, "the upgrade reached the upstream");
      assert.strictEqual(seen["x-internal-token"], undefined);
      assert.strictEqual(seen["x-forwarded-for"], undefined);
      assert.strictEqual(seen.forwarded, undefined);
      assert.strictEqual(seen.upgrade, "websocket");
    } finally {
      await closeServer(proxy);
      await closeServer(upstream);
    }
  });

  test("httpOnly-cookie session: the access cookie authenticates the handshake through the gateway", async () => {
    const general = await generalOf(WS_A, ALICE);
    const cookie = `rm_access=${tokenFor(ALICE)}; theme=dark`;
    const alice = await connect(null, { url: gatewayUrl, origin: "http://localhost:5173", cookie });
    assert.deepStrictEqual((await ack(alice, "workspace:join", { workspaceId: WS_A })).ok, true, "the socket is Alice's");
    const joined = await ack(alice, "channel:join", { channelId: general });
    assert.strictEqual(joined.ok, true);
    // Without a checked Origin the cookie is not honoured (cross-site WebSocket hijacking).
    await assert.rejects(connect(null, { url: gatewayUrl, cookie }), /Authentication required/);
    // A bad cookie is refused like a bad token.
    await assert.rejects(
      connect(null, { url: gatewayUrl, origin: "http://localhost:5173", cookie: "rm_access=not-a-token" }),
      /Invalid or expired access token/
    );
  });

  test("the gateway passes the access cookie on as a Bearer header and never forwards cookies", async () => {
    const { createChatSocketUpgrade } = await import("../services/api-gateway/src/realtime/chat-socket-proxy");
    const seen: http.IncomingHttpHeaders[] = [];
    const upstream = http.createServer();
    upstream.on("upgrade", (req, socket) => {
      seen.push(req.headers);
      socket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
    });
    const upstreamUrl = await listenOn(upstream);
    const proxy = http.createServer();
    proxy.on(
      "upgrade",
      createChatSocketUpgrade({
        target: upstreamUrl,
        isAllowedOrigin: (origin) => origin === "http://localhost:5173",
        strippedHeaders: gatewayApp.CLIENT_HEADERS_NEVER_FORWARDED,
      })
    );
    const proxyUrl = await listenOn(proxy);
    const port = Number(new URL(proxyUrl).port);
    const path = "/socket.io/?EIO=4&transport=websocket";
    try {
      await rawUpgrade(port, path, { Origin: "http://localhost:5173", Cookie: "rm_access=abc.def.ghi; rm_refresh=r" });
      assert.strictEqual(seen[0].authorization, "Bearer abc.def.ghi");
      assert.strictEqual(seen[0].cookie, undefined, "no cookie reaches chat-service");

      await rawUpgrade(port, path, { Cookie: "rm_access=abc.def.ghi" });
      assert.strictEqual(seen[1].authorization, undefined, "no Origin: the cookie is not used");
      assert.strictEqual(seen[1].cookie, undefined);

      await rawUpgrade(port, path, { Origin: "http://localhost:5173", Cookie: "rm_access=abc", Authorization: "Bearer explicit" });
      assert.strictEqual(seen[2].authorization, "Bearer explicit", "an explicit header wins");
    } finally {
      await closeServer(proxy);
      await closeServer(upstream);
    }
  });

  test("closeAll (shutdown) drops proxied sockets so clients reconnect, and chat-service sees it at once", async () => {
    const bob = await connect(BOB); // directly on chat-service
    await ack(bob, "workspace:join", { workspaceId: WS_A });
    const socket = await connect(ALICE, { url: gatewayUrl, origin: "http://localhost:5173" });
    await ack(socket, "workspace:join", { workspaceId: WS_A });
    assert.ok(gatewayApp.chatSocketUpgrade.openCount() >= 1);

    const dropped = waitFor(socket, "disconnect");
    // The upstream half is closed too (http-proxy alone leaves it open until
    // Socket.IO's ping timeout), so Alice is offline right away.
    const offline = waitFor(bob, "presence", 2000);
    gatewayApp.chatSocketUpgrade.closeAll();
    assert.strictEqual(await dropped, "transport close", "a transport close, so the client would reconnect");
    assert.deepStrictEqual(await offline, { workspaceId: WS_A, userId: ALICE, online: false });
    assert.strictEqual(gatewayApp.chatSocketUpgrade.openCount(), 0);
  });
});
