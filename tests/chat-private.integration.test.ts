import assert from "node:assert";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, before, after, beforeEach, afterEach } from "node:test";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { setTestSecrets } from "./helpers/test-env";
import { infraDescribe } from "./helpers/infra";
import { mongoSkip, connectTestDatabase } from "./helpers/test-mongo";
import { MAX_CHANNELS_PER_WORKSPACE, createChannelSchema } from "../packages/validation/schemas/chat.schema";

/*
 * Phase 7, PR 4: private groups, direct messages and unread counts (real
 * chat-service app with Socket.IO + real MongoDB). workspace-service is a
 * local stub driven by the caller's JWT; the first member of a workspace is
 * its owner.
 *
 * Covers: who sees what (members only, the owner included: 404 everywhere
 * else, over REST and on channel:join), private group members (add, remove,
 * leave, admin hand-over, archive when empty), direct messages (one per pair,
 * also when both open it at once), moderation per channel type, unread
 * counts and read markers, the internal removal route, and that live events
 * of private groups and direct messages reach their members only.
 */

setTestSecrets();

const id = () => new mongoose.Types.ObjectId().toString();
const WS_A = id();
const WS_B = id();
const ALICE = id(); // owner of WS_A
const BOB = id();
const CAROL = id();
const DAVE = id();
const MALLORY = id(); // WS_B only
const MEMBERS: Record<string, string[]> = { [WS_A]: [ALICE, BOB, CAROL, DAVE], [WS_B]: [MALLORY] };

let db: Awaited<ReturnType<typeof connectTestDatabase>> | undefined;
let chatServer: http.Server;
let chatUrl = "";
let workspaceStub: http.Server;
let Channel: any;
let Message: any;
let ChannelRead: any;
let realtime: typeof import("../services/chat-service/src/realtime/realtime");

const tokenFor = (userId: string) => jwt.sign({ userId }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256", expiresIn: "5m" });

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
    let userId = "";
    try {
      userId = (jwt.verify(String(req.headers.authorization).replace(/^Bearer /, ""), process.env.JWT_ACCESS_SECRET!) as any).userId;
    } catch {
      res.statusCode = 401;
      return void res.end("{}");
    }
    res.setHeader("Content-Type", "application/json");
    const membership = /^\/api\/workspaces\/([^/]+)\/membership$/.exec(req.url || "");
    if (membership) {
      const members = MEMBERS[membership[1]] ?? [];
      return void res.end(JSON.stringify({ success: true, data: { isMember: members.includes(userId), isOwner: members[0] === userId } }));
    }
    // GET /api/workspaces/:id, used to check picked members (getWorkspaceMemberIds).
    const workspace = /^\/api\/workspaces\/([^/]+)$/.exec(req.url || "");
    if (workspace && (MEMBERS[workspace[1]] ?? []).includes(userId)) {
      return void res.end(JSON.stringify({ success: true, data: { _id: workspace[1], members: MEMBERS[workspace[1]] } }));
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ success: false }));
  });
  process.env.WORKSPACE_SERVICE_URL = await listenOn(workspaceStub);

  db = await connectTestDatabase("chat-private");
  ({ Channel } = await import("../services/chat-service/src/models/Channel"));
  ({ Message } = await import("../services/chat-service/src/models/Message"));
  ({ ChannelRead } = await import("../services/chat-service/src/models/ChannelRead"));
  await Channel.syncIndexes();
  await Message.syncIndexes();
  await ChannelRead.syncIndexes();

  const { default: chatApp } = await import("../services/chat-service/src/app");
  realtime = await import("../services/chat-service/src/realtime/realtime");
  chatServer = http.createServer(chatApp);
  realtime.attachRealtime(chatServer);
  chatUrl = await listenOn(chatServer);
});

after(async () => {
  realtime?.closeRealtime();
  await closeServer(chatServer);
  await closeServer(workspaceStub);
  await db?.cleanup();
});

const clients: ClientSocket[] = [];
beforeEach(async () => {
  if (mongoSkip) return;
  await Promise.all([Channel.deleteMany({}), Message.deleteMany({}), ChannelRead.deleteMany({})]);
});
afterEach(async () => {
  for (const socket of clients.splice(0)) socket.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 50));
});

const api = async (method: string, path: string, userId: string, body?: unknown) => {
  const res = await fetch(`${chatUrl}/api/chat/workspaces/${WS_A}${path}`, {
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

let seq = 0;
const send = (userId: string, channelId: string, body = `m${++seq}`) =>
  api("POST", `/channels/${channelId}/messages`, userId, { body, clientMessageId: `priv-test-${++seq}-${Date.now()}` });
const list = async (userId: string) => {
  const res = await api("GET", "/channels", userId);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body.data as any[];
};
const group = async (creator: string, name: string, memberIds: string[]) => {
  const res = await api("POST", "/channels", creator, { name, type: "private", memberIds });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
};

const connect = (userId: string) =>
  new Promise<ClientSocket>((resolve, reject) => {
    const socket = ioClient(chatUrl, {
      path: "/socket.io",
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
      auth: { token: tokenFor(userId) },
    });
    clients.push(socket);
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
const ack = (socket: ClientSocket, event: string, payload?: unknown): Promise<any> => socket.timeout(5000).emitWithAck(event, payload);
const joined = async (userId: string) => {
  const socket = await connect(userId);
  assert.strictEqual((await ack(socket, "workspace:join", { workspaceId: WS_A })).ok, true);
  return socket;
};
/** Every `event` payload the socket receives from now on. */
const record = (socket: ClientSocket, event: string) => {
  const seen: any[] = [];
  socket.on(event, (payload) => seen.push(payload));
  return seen;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

test("schema: memberIds only for private channels; the dm- prefix is reserved", () => {
  assert.strictEqual(createChannelSchema.safeParse({ name: "x", memberIds: [BOB] }).success, false);
  assert.strictEqual(createChannelSchema.safeParse({ name: "x", type: "private", memberIds: [BOB, BOB] }).success, false);
  assert.strictEqual(createChannelSchema.safeParse({ name: "x", type: "dm" }).success, false, "DMs are opened, not created");
  assert.strictEqual(createChannelSchema.safeParse({ name: "dm-anything" }).success, false);
  assert.strictEqual(createChannelSchema.safeParse({ name: "x", type: "private", memberIds: [BOB] }).success, true);
});

infraDescribe("Phase 7: private groups and direct messages (real MongoDB)", mongoSkip, () => {
  test("channels from before PR 4 (no type) stay public; the list says type and unreadCount", async () => {
    await list(ALICE);
    await Channel.collection.insertOne({ workspaceId: WS_A, name: "legacy", description: "", createdBy: BOB, isDefault: false, archivedAt: null });
    const channels = await list(CAROL);
    const legacy = channels.find((c) => c.name === "legacy");
    assert.strictEqual(legacy.type, "public");
    assert.strictEqual(legacy.memberIds, undefined, "public channels carry no member list");
    assert.strictEqual(legacy.unreadCount, 0);
    assert.strictEqual((await send(CAROL, legacy._id)).status, 201);
  });

  test("a private group is invisible to everyone else, the workspace owner included (404, never 403)", async () => {
    const g = await group(BOB, "secret-plans", [CAROL]);
    assert.deepStrictEqual(g.memberIds, [BOB, CAROL], "the creator is a member");
    assert.strictEqual(g.type, "private");
    const msg = (await send(CAROL, g._id, "hush")).body.data;

    assert.ok((await list(CAROL)).some((c) => c._id === g._id));
    for (const outsider of [ALICE, DAVE]) {
      assert.ok(!(await list(outsider)).some((c) => c._id === g._id), "not listed");
      const attempts = [
        api("GET", `/channels/${g._id}/messages`, outsider),
        send(outsider, g._id),
        api("PATCH", `/channels/${g._id}`, outsider, { description: "x" }),
        api("POST", `/channels/${g._id}/members`, outsider, { userIds: [outsider] }),
        api("DELETE", `/channels/${g._id}/members/${BOB}`, outsider),
        api("POST", `/channels/${g._id}/read`, outsider),
        api("PATCH", `/messages/${msg._id}`, outsider, { body: "x" }),
        api("DELETE", `/messages/${msg._id}`, outsider),
        api("POST", `/messages/${msg._id}/reactions`, outsider, { emoji: "👍" }),
      ];
      for (const res of await Promise.all(attempts)) assert.strictEqual(res.status, 404, JSON.stringify(res.body));
    }
    assert.strictEqual((await Message.findById(msg._id).lean()).body, "hush", "the owner could not delete it");
  });

  test("picked members must belong to the workspace; group names share the workspace's namespace", async () => {
    const outsider = await api("POST", "/channels", BOB, { name: "mixed", type: "private", memberIds: [CAROL, MALLORY] });
    assert.strictEqual(outsider.status, 400);
    assert.match(outsider.body.message, /not a member of this workspace/);
    await group(BOB, "taken", []);
    assert.strictEqual((await api("POST", "/channels", ALICE, { name: "taken" })).status, 409);
  });

  test("members: anyone in the group adds; only its admin removes others; anyone leaves", async () => {
    const g = await group(BOB, "team", [CAROL]);
    const added = await api("POST", `/channels/${g._id}/members`, CAROL, { userIds: [DAVE, CAROL] });
    assert.strictEqual(added.status, 200);
    assert.deepStrictEqual(added.body.added, [DAVE], "people already in are skipped");
    assert.deepStrictEqual(added.body.data.memberIds, [BOB, CAROL, DAVE]);
    assert.strictEqual((await api("POST", `/channels/${g._id}/members`, CAROL, { userIds: [MALLORY] })).status, 400);

    assert.strictEqual((await api("DELETE", `/channels/${g._id}/members/${DAVE}`, CAROL)).status, 403);
    assert.strictEqual((await api("DELETE", `/channels/${g._id}/members/${DAVE}`, BOB)).status, 200);
    assert.strictEqual((await api("GET", `/channels/${g._id}/messages`, DAVE)).status, 404, "removed: no access");
    assert.strictEqual((await api("DELETE", `/channels/${g._id}/members/${DAVE}`, BOB)).status, 404);
    assert.strictEqual((await api("DELETE", `/channels/${g._id}/members/${CAROL}`, CAROL)).status, 200, "leaving");
    assert.ok(!(await list(CAROL)).some((c) => c._id === g._id));
  });

  test("when the admin leaves the next member takes over; when the last one leaves the group is archived", async () => {
    const g = await group(BOB, "handover", [CAROL, DAVE]);
    const left = await api("DELETE", `/channels/${g._id}/members/${BOB}`, BOB);
    assert.strictEqual(left.body.data.createdBy, CAROL);
    assert.strictEqual((await api("PATCH", `/channels/${g._id}`, CAROL, { name: "renamed" })).status, 200, "the new admin manages it");
    assert.strictEqual((await api("DELETE", `/channels/${g._id}/members/${CAROL}`, DAVE)).status, 403);
    await api("DELETE", `/channels/${g._id}/members/${CAROL}`, CAROL);
    const last = await api("DELETE", `/channels/${g._id}/members/${DAVE}`, DAVE);
    assert.deepStrictEqual(last.body.data.memberIds, []);
    assert.ok(last.body.data.archivedAt, "an empty group is archived");
  });

  test("only private groups have members; a private group is managed by its admin, not the workspace owner", async () => {
    const gen = (await list(ALICE)).find((c) => c.isDefault);
    assert.strictEqual((await api("POST", `/channels/${gen._id}/members`, ALICE, { userIds: [BOB] })).status, 409);
    const g = await group(BOB, "bobs", [ALICE]);
    assert.strictEqual((await api("PATCH", `/channels/${g._id}`, ALICE, { archived: true })).status, 403, "owner but not admin");
    assert.strictEqual((await api("PATCH", `/channels/${g._id}`, BOB, { archived: true })).status, 200);
  });

  test("a direct message: one per pair, whoever opens it, also when both open it at once", async () => {
    const [a, b] = await Promise.all([api("POST", "/dms", BOB, { userId: CAROL }), api("POST", "/dms", CAROL, { userId: BOB })]);
    assert.ok([a.status, b.status].includes(201));
    assert.strictEqual(a.body.data._id, b.body.data._id);
    assert.strictEqual(await Channel.countDocuments({ workspaceId: WS_A, type: "dm" }), 1);
    const dm = a.body.data;
    assert.strictEqual(dm.type, "dm");
    assert.deepStrictEqual(dm.memberIds, [BOB, CAROL].sort());
    const again = await api("POST", "/dms", BOB, { userId: CAROL });
    assert.strictEqual(again.status, 200);
    assert.strictEqual(again.body.created, false);

    assert.strictEqual((await api("POST", "/dms", BOB, { userId: BOB })).status, 400);
    assert.strictEqual((await api("POST", "/dms", BOB, { userId: MALLORY })).status, 400, "not in this workspace");
    assert.strictEqual((await api("PATCH", `/channels/${dm._id}`, BOB, { name: "ours" })).status, 409);
    assert.strictEqual((await api("POST", `/channels/${dm._id}/members`, BOB, { userIds: [DAVE] })).status, 409);
    assert.strictEqual((await api("GET", `/channels/${dm._id}/messages`, ALICE)).status, 404, "the owner cannot read it");
  });

  test(`direct messages do not count toward the ${MAX_CHANNELS_PER_WORKSPACE}-channel limit`, async () => {
    await list(ALICE);
    await Channel.insertMany(
      Array.from({ length: MAX_CHANNELS_PER_WORKSPACE - 2 }, (_, i) => ({ workspaceId: WS_A, name: `c-${i}`, createdBy: ALICE }))
    );
    await api("POST", "/dms", BOB, { userId: CAROL });
    await api("POST", "/dms", BOB, { userId: DAVE });
    assert.strictEqual((await api("POST", "/channels", ALICE, { name: "fiftieth" })).status, 201);
    assert.strictEqual((await api("POST", "/channels", ALICE, { name: "fifty-first" })).status, 409);
  });

  test("moderation: owner in public channels, the admin in a private group, nobody but the author in a DM", async () => {
    const g = await group(BOB, "mod", [CAROL, DAVE]);
    const carolsInGroup = (await send(CAROL, g._id)).body.data;
    assert.strictEqual((await api("DELETE", `/messages/${carolsInGroup._id}`, DAVE)).status, 403);
    assert.strictEqual((await api("DELETE", `/messages/${carolsInGroup._id}`, BOB)).status, 204, "the group's admin");

    const dm = (await api("POST", "/dms", ALICE, { userId: CAROL })).body.data;
    const carolsInDm = (await send(CAROL, dm._id)).body.data;
    assert.strictEqual((await api("DELETE", `/messages/${carolsInDm._id}`, ALICE)).status, 403, "owner, but a DM");

    const gen = (await list(ALICE)).find((c) => c.isDefault);
    const carolsInGeneral = (await send(CAROL, gen._id)).body.data;
    assert.strictEqual((await api("DELETE", `/messages/${carolsInGeneral._id}`, ALICE)).status, 204);
  });

  test("unread counts: others' messages after the read marker, not deleted; reading clears them", async () => {
    const gen = (await list(CAROL)).find((c) => c.isDefault); // CAROL's marker starts now
    await new Promise((resolve) => setTimeout(resolve, 5));
    await send(BOB, gen._id);
    const second = (await send(BOB, gen._id)).body.data;
    await send(BOB, gen._id);
    await send(CAROL, gen._id); // her own: never unread
    await api("DELETE", `/messages/${second._id}`, BOB);
    assert.strictEqual((await list(CAROL)).find((c) => c.isDefault).unreadCount, 2);

    assert.strictEqual((await api("POST", `/channels/${gen._id}/read`, CAROL)).status, 204);
    assert.strictEqual((await list(CAROL)).find((c) => c.isDefault).unreadCount, 0);

    // Added to a group: everything from then on counts, before her first list.
    const g = await group(BOB, "fresh", [DAVE]);
    await api("POST", `/channels/${g._id}/members`, BOB, { userIds: [CAROL] });
    await send(BOB, g._id);
    await send(DAVE, g._id);
    assert.strictEqual((await list(CAROL)).find((c) => c._id === g._id).unreadCount, 2);
  });

  test("leaving the workspace takes the member out of its private groups; direct messages stay", async () => {
    const g = await group(BOB, "gone", [DAVE]);
    const dm = (await api("POST", "/dms", BOB, { userId: DAVE })).body.data;
    const res = await fetch(`${chatUrl}/internal/workspaces/${WS_A}/members/${DAVE}/disconnect`, {
      method: "POST",
      headers: { "x-internal-token": process.env.INTERNAL_SERVICE_TOKEN! },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual((await res.json()).data.groups, 1);
    assert.deepStrictEqual((await Channel.findById(g._id).lean()).memberIds, [BOB]);
    assert.deepStrictEqual((await Channel.findById(dm._id).lean()).memberIds, [BOB, DAVE].sort());
  });

  test("live: a private group's events reach its members only; public ones reach everyone", async () => {
    const [bob, carol, dave] = await Promise.all([joined(BOB), joined(CAROL), joined(DAVE)]);
    const created = { bob: record(bob, "channel:created"), carol: record(carol, "channel:created"), dave: record(dave, "channel:created") };
    const activity = { bob: record(bob, "channel:activity"), carol: record(carol, "channel:activity"), dave: record(dave, "channel:activity") };

    const g = await group(BOB, "live-group", [CAROL]);
    await settle();
    assert.deepStrictEqual([created.bob.length, created.carol.length, created.dave.length], [1, 1, 0]);
    assert.strictEqual(created.carol[0].channel._id, g._id);

    await send(BOB, g._id, "psst");
    await settle();
    assert.deepStrictEqual([activity.bob.length, activity.carol.length, activity.dave.length], [1, 1, 0]);
    assert.deepStrictEqual(Object.keys(activity.carol[0]).sort(), ["authorId", "channelId", "createdAt", "mentionIds", "messageId", "workspaceId"]);

    const pub = (await api("POST", "/channels", BOB, { name: "live-public" })).body.data;
    await send(CAROL, pub._id);
    await settle();
    assert.strictEqual(created.dave.length, 1, "public channel: everyone");
    assert.strictEqual(activity.dave.length, 1);

    const dm = (await api("POST", "/dms", BOB, { userId: CAROL })).body.data;
    await settle();
    assert.ok(created.carol.some((e) => e.channel._id === dm._id));
    assert.ok(!created.dave.some((e) => e.channel._id === dm._id));
  });

  test("live: joining a private group needs membership; a removed member is taken out of its room at once", async () => {
    const g = await group(BOB, "room", [CAROL]);
    const [carol, dave] = await Promise.all([joined(CAROL), joined(DAVE)]);
    assert.deepStrictEqual(await ack(dave, "channel:join", { channelId: g._id }), { ok: false, status: 404, error: "Channel not found" });
    assert.strictEqual((await ack(carol, "channel:join", { channelId: g._id })).ok, true);

    const messages = record(carol, "message:new");
    const removed = record(carol, "channel:removed");
    await api("DELETE", `/channels/${g._id}/members/${CAROL}`, BOB);
    await settle();
    assert.deepStrictEqual(removed, [{ workspaceId: WS_A, channelId: g._id }]);
    await send(BOB, g._id, "after she left");
    await settle();
    assert.strictEqual(messages.length, 0, "no messages after removal");
  });

  test("live: reading in one tab clears the badge in the user's other tabs only", async () => {
    const gen = (await list(CAROL)).find((c) => c.isDefault);
    const [tab1, tab2, bob] = await Promise.all([joined(CAROL), joined(CAROL), joined(BOB)]);
    const reads = { tab1: record(tab1, "channel:read"), tab2: record(tab2, "channel:read"), bob: record(bob, "channel:read") };
    await api("POST", `/channels/${gen._id}/read`, CAROL);
    await settle();
    assert.deepStrictEqual([reads.tab1.length, reads.tab2.length, reads.bob.length], [1, 1, 0]);
    assert.strictEqual(reads.tab2[0].channelId, gen._id);
  });
});
