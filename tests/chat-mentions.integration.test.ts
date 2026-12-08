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
import {
  extractMentionIds,
  MAX_MENTIONS_PER_MESSAGE,
  mentionToken,
  replaceMentions,
  sendMessageSchema,
} from "../packages/validation/schemas/chat.schema";

/*
 * Phase 7, PR 5: @mentions (real chat-service app with Socket.IO + real
 * MongoDB; workspace-service stubbed). A mention is stored as `<@userId>` in
 * the body; the server keeps, as `mentionIds`, only the people who can see
 * the channel (never the author), recalculates them on edit, clears them on
 * delete, counts unread mentions per channel, and tells mentioned people
 * live (`mention:new`, to them only). A send whose clientMessageId starts
 * with "agent:" is marked `via: "agent"`.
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

  db = await connectTestDatabase("chat-mentions");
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
  api("POST", `/channels/${channelId}/messages`, userId, { body, clientMessageId: `mention-test-${++seq}-${Date.now()}` });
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
const at = (userId: string) => mentionToken(userId);
const sendAs = (userId: string, channelId: string, body: string, clientMessageId: string) =>
  api("POST", `/channels/${channelId}/messages`, userId, { body, clientMessageId });
const general = async (userId = ALICE) => (await list(userId)).find((c) => c.isDefault);

test("schema: mention tokens are read in order, once each, lowercased; more than 20 people is refused", () => {
  const upper = BOB.toUpperCase();
  assert.deepStrictEqual(extractMentionIds(`hi <@${upper}> and <@${CAROL}>, again <@${BOB}>`), [BOB, CAROL]);
  assert.deepStrictEqual(extractMentionIds("an email <a@b.c>, <@123>, @bob"), [], "only <@24-hex> counts");
  assert.strictEqual(replaceMentions(`hi ${at(BOB)}!`, (userId) => (userId === BOB ? "@Bob" : "?")), "hi @Bob!");

  const many = (n: number) => Array.from({ length: n }, () => at(id())).join(" ");
  assert.strictEqual(sendMessageSchema.safeParse({ body: many(MAX_MENTIONS_PER_MESSAGE), clientMessageId: "abcdefgh" }).success, true);
  const tooMany = sendMessageSchema.safeParse({ body: many(MAX_MENTIONS_PER_MESSAGE + 1), clientMessageId: "abcdefgh" });
  assert.strictEqual(tooMany.success, false);
  assert.match(tooMany.error!.issues[0].message, /at most 20 people/);
});

infraDescribe("Phase 7: @mentions and agent-posted messages (real MongoDB)", mongoSkip, () => {
  test("public channel: workspace members are mentioned; yourself, other workspaces and unknown ids are not; the body is kept", async () => {
    const ch = await general();
    const body = `${at(BOB)} ${at(CAROL)} ${at(ALICE)} ${at(MALLORY)} ${at(id())} please look`;
    const res = await send(ALICE, ch._id, body);
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    assert.deepStrictEqual(res.body.data.mentionIds, [BOB, CAROL]);
    assert.strictEqual(res.body.data.body, body, "unresolved tokens stay as text");
    assert.strictEqual(res.body.data.via, undefined);
    const stored = await Message.findById(res.body.data._id).lean();
    assert.deepStrictEqual(stored.mentionIds, [BOB, CAROL]);

    // A message without a mention does not ask workspace-service for the member list.
    assert.deepStrictEqual((await send(ALICE, ch._id, "no mentions")).body.data.mentionIds, []);
  });

  test("private group and DM: only their members can be mentioned (an outsider is not told, the owner neither)", async () => {
    const g = await group(BOB, "inner-circle", [CAROL]);
    const outsider = await joined(DAVE);
    const owner = await joined(ALICE);
    const seenByDave = record(outsider, "mention:new");
    const seenByAlice = record(owner, "mention:new");
    const res = await send(BOB, g._id, `${at(CAROL)} ${at(DAVE)} ${at(ALICE)} secret`);
    assert.deepStrictEqual(res.body.data.mentionIds, [CAROL]);

    const dm = (await api("POST", "/dms", BOB, { userId: DAVE })).body.data;
    assert.deepStrictEqual((await send(BOB, dm._id, `${at(DAVE)} ${at(CAROL)}`)).body.data.mentionIds, [DAVE]);
    await settle();
    assert.strictEqual(seenByAlice.length, 0, "the owner is not in the group and was not mentioned anywhere");
    assert.deepStrictEqual(seenByDave.map((n) => n.channelId), [dm._id], "Dave is told about the DM only, not the group");
  });

  test("edit: mentions are worked out again; only newly mentioned people are told; delete clears them", async () => {
    const ch = await general();
    const bob = await joined(BOB);
    const carol = await joined(CAROL);
    const toBob = record(bob, "mention:new");
    const toCarol = record(carol, "mention:new");

    const msg = (await send(ALICE, ch._id, `${at(BOB)} first`)).body.data;
    await settle();
    assert.strictEqual(toBob.length, 1);

    const edited = await api("PATCH", `/messages/${msg._id}`, ALICE, { body: `${at(BOB)} ${at(CAROL)} second` });
    assert.strictEqual(edited.status, 200, JSON.stringify(edited.body));
    assert.deepStrictEqual(edited.body.data.mentionIds, [BOB, CAROL]);
    await settle();
    assert.strictEqual(toBob.length, 1, "Bob was already mentioned: not told again");
    assert.strictEqual(toCarol.length, 1);
    assert.strictEqual(toCarol[0].messageId, msg._id);

    const dropped = await api("PATCH", `/messages/${msg._id}`, ALICE, { body: "nobody now" });
    assert.deepStrictEqual(dropped.body.data.mentionIds, []);

    const again = (await send(ALICE, ch._id, `${at(BOB)} third`)).body.data;
    assert.strictEqual((await api("DELETE", `/messages/${again._id}`, ALICE)).status, 204);
    assert.deepStrictEqual((await Message.findById(again._id).lean()).mentionIds, []);
  });

  test("mentionCount: unread messages that mention you; your own never; read clears it; old messages without mentionIds are fine", async () => {
    const ch = await general(BOB); // Bob's read marker starts now
    await new Promise((resolve) => setTimeout(resolve, 5));
    await send(ALICE, ch._id, "plain");
    await send(ALICE, ch._id, `${at(BOB)} look`);
    await send(CAROL, ch._id, `${at(BOB)} ${at(BOB)} also`);
    await send(BOB, ch._id, `${at(BOB)} note to self`);
    // A message stored before PR 5 (no mentionIds field).
    await Message.collection.insertOne({
      workspaceId: WS_A,
      channelId: new mongoose.Types.ObjectId(ch._id),
      authorId: CAROL,
      body: "legacy",
      clientMessageId: `legacy-${Date.now()}`,
      reactions: [],
      editedAt: null,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    let mine = (await list(BOB)).find((c) => c._id === ch._id);
    assert.strictEqual(mine.unreadCount, 4, "plain, two mentions, legacy; not Bob's own");
    assert.strictEqual(mine.mentionCount, 2);
    assert.strictEqual((await list(CAROL)).find((c) => c._id === ch._id).mentionCount, 0);

    assert.strictEqual((await api("POST", `/channels/${ch._id}/read`, BOB)).status, 204);
    mine = (await list(BOB)).find((c) => c._id === ch._id);
    assert.deepStrictEqual([mine.unreadCount, mine.mentionCount], [0, 0]);
  });

  test("live: channel:activity carries mentionIds; mention:new goes to the mentioned only, once (not for a replayed send)", async () => {
    const ch = await general();
    const bob = await joined(BOB);
    const carol = await joined(CAROL);
    const activityForCarol = record(carol, "channel:activity");
    const toBob = record(bob, "mention:new");
    const toCarol = record(carol, "mention:new");

    const clientMessageId = `mention-live-${Date.now()}`;
    const first = await sendAs(ALICE, ch._id, `${at(BOB)} ping`, clientMessageId);
    const replay = await sendAs(ALICE, ch._id, `${at(BOB)} ping`, clientMessageId);
    assert.deepStrictEqual([first.status, replay.status], [201, 200]);
    await settle();

    assert.strictEqual(activityForCarol.length, 1);
    assert.deepStrictEqual(activityForCarol[0].mentionIds, [BOB]);
    assert.strictEqual(toBob.length, 1);
    assert.deepStrictEqual(Object.keys(toBob[0]).sort(), ["authorId", "channelId", "createdAt", "messageId", "workspaceId"]);
    assert.strictEqual(toBob[0].authorId, ALICE);
    assert.strictEqual(toBob[0].workspaceId, WS_A);
    assert.strictEqual(toCarol.length, 0);
  });

  test('a send whose clientMessageId starts with "agent:" is marked via "agent"', async () => {
    const ch = await general();
    const agent = await sendAs(ALICE, ch._id, "Posted for Alice", `agent:${id()}:1`);
    assert.strictEqual(agent.status, 201, JSON.stringify(agent.body));
    assert.strictEqual(agent.body.data.via, "agent");
    assert.strictEqual(agent.body.data.authorId, ALICE, "still Alice's message");
    assert.strictEqual((await sendAs(ALICE, ch._id, "typed", `web:${id()}`)).body.data.via, undefined);
  });
});
