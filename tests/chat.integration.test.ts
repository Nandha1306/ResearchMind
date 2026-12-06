import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { test, describe, before, after, beforeEach } from "node:test";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { setTestSecrets, listen } from "./helpers/test-env";
import { infraDescribe } from "./helpers/infra";
import { mongoSkip, connectTestDatabase } from "./helpers/test-mongo";
import {
  MAX_CHANNELS_PER_WORKSPACE,
  MAX_MESSAGE_LENGTH,
  MAX_REACTIONS_PER_MESSAGE,
  createChannelSchema,
  isValidEmoji,
} from "../packages/validation/schemas/chat.schema";
import { encodeCursor } from "../packages/shared/http/list-page";

/*
 * Phase 7, PR 1: chat-service REST (real app + real MongoDB). workspace-service
 * is a local stub driven by the caller's JWT, like the real one; the first
 * member of a workspace is its owner.
 *
 * Covers: #general on first use, channel rules (names, limits, creator/owner,
 * archive), workspace isolation (403 / 404), idempotent send, history paging
 * and catch-up, edit and delete rules, reactions (toggle, limits, races).
 */

setTestSecrets();

const id = () => new mongoose.Types.ObjectId().toString();
const WS_A = id();
const WS_B = id();
const ALICE = id(); // owner of WS_A
const BOB = id(); // member of WS_A
const MALLORY = id(); // owner of WS_B only
const MEMBERS: Record<string, string[]> = { [WS_A]: [ALICE, BOB], [WS_B]: [MALLORY] };

let db: Awaited<ReturnType<typeof connectTestDatabase>> | undefined;
let app: { url: string; close: () => Promise<void> };
let workspaceStub: { url: string; close: () => Promise<void> };
let workspaceServiceDown = false;
let Channel: any;
let Message: any;

const tokenFor = (userId: string) =>
  jwt.sign({ userId }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256", expiresIn: "5m" });

before(async () => {
  if (mongoSkip) return;

  workspaceStub = await listen((req, res) => {
    if (workspaceServiceDown) {
      res.statusCode = 503;
      return void res.end("{}");
    }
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
      return void res.end(
        JSON.stringify({ success: true, data: { isMember: members.includes(userId), isOwner: members[0] === userId } })
      );
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ success: false }));
  });
  process.env.WORKSPACE_SERVICE_URL = workspaceStub.url;

  db = await connectTestDatabase("chat");
  ({ Channel } = await import("../services/chat-service/src/models/Channel"));
  ({ Message } = await import("../services/chat-service/src/models/Message"));
  await Channel.syncIndexes();
  await Message.syncIndexes();
  const { default: chatApp } = await import("../services/chat-service/src/app");
  app = await listen(chatApp);
});

after(async () => {
  await app?.close();
  await workspaceStub?.close();
  await db?.cleanup();
});

beforeEach(async () => {
  workspaceServiceDown = false;
  if (!mongoSkip) {
    await Channel.deleteMany({});
    await Message.deleteMany({});
  }
});

const api = async (method: string, path: string, userId: string, body?: unknown) => {
  const res = await fetch(`${app.url}/api/chat${path}`, {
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
const cid = () => `test-msg-${++seq}-${Date.now()}`;

const general = async (ws = WS_A, user = ALICE) => {
  const res = await api("GET", `/workspaces/${ws}/channels`, user);
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  return res.body.data.find((c: any) => c.isDefault);
};
const makeChannel = async (name: string, user = ALICE, ws = WS_A) => {
  const res = await api("POST", `/workspaces/${ws}/channels`, user, { name });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
};
const send = async (channelId: string, body: string, user = ALICE, clientMessageId = cid(), ws = WS_A) =>
  api("POST", `/workspaces/${ws}/channels/${channelId}/messages`, user, { body, clientMessageId });

describe("chat schemas", () => {
  test("channel names are normalised to lowercase and must be hyphenated words", () => {
    assert.strictEqual(createChannelSchema.parse({ name: "  Research-Papers " }).name, "research-papers");
    for (const bad of ["two words", "under_score", "-lead", "trail-", "double--hyphen", "#general", "", "x".repeat(81)]) {
      assert.strictEqual(createChannelSchema.safeParse({ name: bad }).success, false, bad);
    }
  });

  test("a reaction must be an emoji (keycaps, flags, skin tones, ZWJ sequences); text and markup are refused", () => {
    for (const ok of ["👍", "❤️", "👍🏽", "👩‍💻", "🇮🇳", "1️⃣", "🎉"]) assert.ok(isValidEmoji(ok), ok);
    for (const bad of ["a", "1", "ok", "<b>", "👍 ", ":)", "", "👍".repeat(20)]) assert.ok(!isValidEmoji(bad), bad);
  });
});

infraDescribe("Phase 7: chat channels (real MongoDB)", mongoSkip, () => {
  test("#general is created on first use, once, even when two first visits race", async () => {
    const [a, b] = await Promise.all([
      api("GET", `/workspaces/${WS_A}/channels`, ALICE),
      api("GET", `/workspaces/${WS_A}/channels`, BOB),
    ]);
    assert.strictEqual(a.status, 200);
    assert.strictEqual(b.status, 200);
    assert.strictEqual(await Channel.countDocuments({ workspaceId: WS_A }), 1);
    assert.strictEqual(a.body.data[0].name, "general");
    assert.strictEqual(a.body.data[0].isDefault, true);
  });

  test("any member creates a channel; names are unique per workspace and 'general' is taken", async () => {
    const created = await makeChannel("Paper-Reviews", BOB);
    assert.strictEqual(created.name, "paper-reviews");
    assert.strictEqual(created.createdBy, BOB);
    assert.strictEqual((await api("POST", `/workspaces/${WS_A}/channels`, ALICE, { name: "paper-reviews" })).status, 409);
    assert.strictEqual((await api("POST", `/workspaces/${WS_A}/channels`, ALICE, { name: "general" })).status, 409);
    assert.strictEqual((await api("POST", `/workspaces/${WS_A}/channels`, ALICE, { name: "bad name" })).status, 400);
    // The same name in another workspace is fine.
    await makeChannel("paper-reviews", MALLORY, WS_B);
  });

  test(`a workspace has at most ${MAX_CHANNELS_PER_WORKSPACE} channels`, async () => {
    await general();
    await Channel.insertMany(
      Array.from({ length: MAX_CHANNELS_PER_WORKSPACE - 1 }, (_, i) => ({ workspaceId: WS_A, name: `c-${i}`, createdBy: ALICE }))
    );
    const res = await api("POST", `/workspaces/${WS_A}/channels`, ALICE, { name: "one-too-many" });
    assert.strictEqual(res.status, 409);
    assert.match(res.body.message, /at most/);
  });

  test("rename or archive: the creator or the owner; #general cannot be renamed or archived", async () => {
    const channel = await makeChannel("bobs-channel", BOB);
    const other = await makeChannel("alices-channel", ALICE);
    assert.strictEqual((await api("PATCH", `/workspaces/${WS_A}/channels/${other._id}`, BOB, { name: "mine-now" })).status, 403);
    const renamed = await api("PATCH", `/workspaces/${WS_A}/channels/${channel._id}`, BOB, { name: "renamed", description: "d" });
    assert.strictEqual(renamed.status, 200);
    assert.strictEqual(renamed.body.data.name, "renamed");
    const archived = await api("PATCH", `/workspaces/${WS_A}/channels/${channel._id}`, ALICE, { archived: true });
    assert.strictEqual(archived.status, 200, "the owner may archive any channel");
    assert.ok(archived.body.data.archivedAt);
    assert.strictEqual((await api("PATCH", `/workspaces/${WS_A}/channels/${channel._id}`, BOB, { name: "alices-channel" })).status, 409);
    const gen = await general();
    assert.strictEqual((await api("PATCH", `/workspaces/${WS_A}/channels/${gen._id}`, ALICE, { archived: true })).status, 409);
    assert.strictEqual((await api("PATCH", `/workspaces/${WS_A}/channels/${gen._id}`, ALICE, { name: "lobby" })).status, 409);
    assert.strictEqual((await api("PATCH", `/workspaces/${WS_A}/channels/${gen._id}`, ALICE, { description: "Hello" })).status, 200);
    assert.strictEqual((await api("PATCH", `/workspaces/${WS_A}/channels/${gen._id}`, ALICE, {})).status, 400);
  });

  test("isolation: non-members get 403; a channel of another workspace is 404; workspace-service down is 503", async () => {
    assert.strictEqual((await api("GET", `/workspaces/${WS_A}/channels`, MALLORY)).status, 403);
    assert.strictEqual((await api("POST", `/workspaces/${WS_A}/channels`, MALLORY, { name: "x-files" })).status, 403);
    const theirs = await makeChannel("secret", MALLORY, WS_B);
    // Alice uses her own workspace in the path with Mallory's channel id.
    assert.strictEqual((await api("GET", `/workspaces/${WS_A}/channels/${theirs._id}/messages`, ALICE)).status, 404);
    assert.strictEqual((await send(theirs._id, "hi", ALICE)).status, 404);
    assert.strictEqual((await api("GET", `/workspaces/${WS_A}/channels/not-an-id/messages`, ALICE)).status, 404);
    assert.strictEqual((await api("GET", `/workspaces/not-a-workspace/channels`, ALICE)).status, 400);
    workspaceServiceDown = true;
    assert.strictEqual((await api("GET", `/workspaces/${WS_A}/channels`, ALICE)).status, 503);
  });

  test("no token is 401", async () => {
    const res = await fetch(`${app.url}/api/chat/workspaces/${WS_A}/channels`);
    assert.strictEqual(res.status, 401);
  });
});

infraDescribe("Phase 7: chat messages (real MongoDB)", mongoSkip, () => {
  test("send, then a retry with the same clientMessageId returns the same message (no double post)", async () => {
    const gen = await general();
    const clientMessageId = cid();
    const first = await send(gen._id, "  Hello **team**  ", ALICE, clientMessageId);
    assert.strictEqual(first.status, 201);
    assert.strictEqual(first.body.replayed, false);
    assert.strictEqual(first.body.data.body, "Hello **team**");
    assert.strictEqual(first.body.data.authorId, ALICE);
    const retry = await send(gen._id, "Hello **team**", ALICE, clientMessageId);
    assert.strictEqual(retry.status, 200);
    assert.strictEqual(retry.body.replayed, true);
    assert.strictEqual(retry.body.data._id, first.body.data._id);
    assert.strictEqual(await Message.countDocuments({}), 1);
    // The same id for another channel is a conflict, not a silent replay.
    const other = await makeChannel("other");
    assert.strictEqual((await send(other._id, "x", ALICE, clientMessageId)).status, 409);
    // Another author may use the same id.
    assert.strictEqual((await send(gen._id, "mine", BOB, clientMessageId)).status, 201);
  });

  test("validation: empty, too long, bad clientMessageId", async () => {
    const gen = await general();
    assert.strictEqual((await send(gen._id, "   ")).status, 400);
    assert.strictEqual((await send(gen._id, "x".repeat(MAX_MESSAGE_LENGTH + 1))).status, 400);
    assert.strictEqual((await send(gen._id, "x".repeat(MAX_MESSAGE_LENGTH))).status, 201);
    assert.strictEqual((await send(gen._id, "hi", ALICE, "short")).status, 400);
    assert.strictEqual((await send(gen._id, "hi", ALICE, "has spaces in it")).status, 400);
  });

  test("history: newest first in pages; cursor goes back; after= catches up oldest first", async () => {
    const gen = await general();
    const ids: string[] = [];
    for (let i = 0; i < 7; i += 1) ids.push((await send(gen._id, `m${i}`)).body.data._id);

    const p1 = await api("GET", `/workspaces/${WS_A}/channels/${gen._id}/messages?limit=3`, BOB);
    assert.deepStrictEqual(p1.body.data.map((m: any) => m.body), ["m6", "m5", "m4"]);
    assert.strictEqual(p1.body.meta.hasMore, true);
    const p2 = await api("GET", `/workspaces/${WS_A}/channels/${gen._id}/messages?limit=3&cursor=${p1.body.meta.nextCursor}`, BOB);
    assert.deepStrictEqual(p2.body.data.map((m: any) => m.body), ["m3", "m2", "m1"]);
    const p3 = await api("GET", `/workspaces/${WS_A}/channels/${gen._id}/messages?limit=3&cursor=${p2.body.meta.nextCursor}`, BOB);
    assert.deepStrictEqual(p3.body.data.map((m: any) => m.body), ["m0"]);
    assert.strictEqual(p3.body.meta.hasMore, false);

    const m2 = await Message.findById(ids[2]).lean();
    const after = encodeCursor(m2.createdAt, String(m2._id));
    const c1 = await api("GET", `/workspaces/${WS_A}/channels/${gen._id}/messages?limit=2&after=${after}`, BOB);
    assert.deepStrictEqual(c1.body.data.map((m: any) => m.body), ["m3", "m4"]);
    const c2 = await api("GET", `/workspaces/${WS_A}/channels/${gen._id}/messages?limit=10&after=${c1.body.meta.nextCursor}`, BOB);
    assert.deepStrictEqual(c2.body.data.map((m: any) => m.body), ["m5", "m6"]);
    assert.strictEqual(c2.body.meta.hasMore, false);

    assert.strictEqual(
      (await api("GET", `/workspaces/${WS_A}/channels/${gen._id}/messages?cursor=${after}&after=${after}`, BOB)).status,
      400
    );
    assert.strictEqual((await api("GET", `/workspaces/${WS_A}/channels/${gen._id}/messages?after=junk!`, BOB)).status, 400);
  });

  test("an archived channel is read-only: history stays, sending is refused", async () => {
    const channel = await makeChannel("old-project", ALICE);
    await send(channel._id, "before archiving");
    await api("PATCH", `/workspaces/${WS_A}/channels/${channel._id}`, ALICE, { archived: true });
    assert.strictEqual((await send(channel._id, "after archiving")).status, 409);
    const history = await api("GET", `/workspaces/${WS_A}/channels/${channel._id}/messages`, BOB);
    assert.deepStrictEqual(history.body.data.map((m: any) => m.body), ["before archiving"]);
  });

  test("edit: the author only, marks editedAt; a deleted message cannot be edited", async () => {
    const gen = await general();
    const msg = (await send(gen._id, "draft", BOB)).body.data;
    assert.strictEqual((await api("PATCH", `/workspaces/${WS_A}/messages/${msg._id}`, ALICE, { body: "hijack" })).status, 403);
    const edited = await api("PATCH", `/workspaces/${WS_A}/messages/${msg._id}`, BOB, { body: "final" });
    assert.strictEqual(edited.status, 200);
    assert.strictEqual(edited.body.data.body, "final");
    assert.ok(edited.body.data.editedAt);
    assert.strictEqual((await api("DELETE", `/workspaces/${WS_A}/messages/${msg._id}`, BOB)).status, 204);
    assert.strictEqual((await api("PATCH", `/workspaces/${WS_A}/messages/${msg._id}`, BOB, { body: "again" })).status, 409);
  });

  test("delete: the author or the owner; the text is really removed; repeating is harmless", async () => {
    const gen = await general();
    const bobs = (await send(gen._id, "bob's secret", BOB)).body.data;
    const alices = (await send(gen._id, "alice's note", ALICE)).body.data;
    assert.strictEqual((await api("DELETE", `/workspaces/${WS_A}/messages/${alices._id}`, BOB)).status, 403);
    assert.strictEqual((await api("DELETE", `/workspaces/${WS_A}/messages/${bobs._id}`, ALICE)).status, 204, "owner moderates");
    assert.strictEqual((await api("DELETE", `/workspaces/${WS_A}/messages/${bobs._id}`, ALICE)).status, 204);
    const stored = await Message.findById(bobs._id).lean();
    assert.strictEqual(stored.body, "");
    assert.ok(stored.deletedAt);
    const raw = await mongoose.connection.db!.collection("messages").findOne({ _id: stored._id });
    assert.ok(!JSON.stringify(raw).includes("bob's secret"));
  });

  test("a message of another workspace is 404 for edit, delete and react", async () => {
    const theirs = await makeChannel("theirs", MALLORY, WS_B);
    const msg = (await send(theirs._id, "private", MALLORY, cid(), WS_B)).body.data;
    assert.strictEqual((await api("PATCH", `/workspaces/${WS_A}/messages/${msg._id}`, ALICE, { body: "x" })).status, 404);
    assert.strictEqual((await api("DELETE", `/workspaces/${WS_A}/messages/${msg._id}`, ALICE)).status, 404);
    assert.strictEqual((await api("POST", `/workspaces/${WS_A}/messages/${msg._id}/reactions`, ALICE, { emoji: "👍" })).status, 404);
  });
});

infraDescribe("Phase 7: chat reactions (real MongoDB)", mongoSkip, () => {
  const react = (messageId: string, emoji: string, user: string) =>
    api("POST", `/workspaces/${WS_A}/messages/${messageId}/reactions`, user, { emoji });

  test("toggle: add, join, remove; an emptied emoji disappears", async () => {
    const gen = await general();
    const msg = (await send(gen._id, "react to me")).body.data;
    let res = await react(msg._id, "👍", ALICE);
    assert.deepStrictEqual(res.body.data.reactions, [{ emoji: "👍", userIds: [ALICE] }]);
    res = await react(msg._id, "👍", BOB);
    assert.deepStrictEqual(res.body.data.reactions, [{ emoji: "👍", userIds: [ALICE, BOB] }]);
    res = await react(msg._id, "👍", ALICE);
    assert.deepStrictEqual(res.body.data.reactions, [{ emoji: "👍", userIds: [BOB] }]);
    res = await react(msg._id, "👍", BOB);
    assert.deepStrictEqual(res.body.data.reactions, []);
    assert.strictEqual((await react(msg._id, "nope", ALICE)).status, 400);
  });

  test("concurrent reactions from two people are both kept", async () => {
    const gen = await general();
    const msg = (await send(gen._id, "race")).body.data;
    await Promise.all([react(msg._id, "🎉", ALICE), react(msg._id, "🎉", BOB)]);
    const stored = await Message.findById(msg._id).lean();
    assert.strictEqual(stored.reactions.length, 1);
    assert.deepStrictEqual([...stored.reactions[0].userIds].sort(), [ALICE, BOB].sort());
  });

  test(`at most ${MAX_REACTIONS_PER_MESSAGE} different emojis; a deleted message takes no reactions`, async () => {
    const gen = await general();
    const msg = (await send(gen._id, "popular")).body.data;
    const emojis = ["😀", "😁", "😂", "🤣", "😃", "😄", "😅", "😆", "😉", "😊", "😋", "😎", "😍", "😘", "🥰", "😗", "😙", "😚", "🙂", "🤗", "🤩"];
    for (const emoji of emojis.slice(0, MAX_REACTIONS_PER_MESSAGE)) assert.strictEqual((await react(msg._id, emoji, ALICE)).status, 200);
    assert.strictEqual((await react(msg._id, emojis[MAX_REACTIONS_PER_MESSAGE], ALICE)).status, 409);
    assert.strictEqual((await react(msg._id, "😀", BOB)).status, 200, "joining an existing emoji is still allowed");
    await api("DELETE", `/workspaces/${WS_A}/messages/${msg._id}`, ALICE);
    assert.strictEqual((await react(msg._id, "😀", BOB)).status, 409);
  });
});

describe("Phase 7: the gateway routes /api/chat", () => {
  const gateway = fs.readFileSync(path.join(__dirname, "..", "services", "api-gateway", "src", "app.ts"), "utf8");

  test("authenticated, a per-user send limit ahead of the general limit, then the proxy", () => {
    const auth = gateway.indexOf('app.use("/api/chat", authenticate)');
    const send = gateway.indexOf('app.post("/api/chat/workspaces/:workspaceId/channels/:channelId/messages", chatMessageRateLimiter)');
    const general = gateway.indexOf('app.use("/api/chat", apiRateLimiter)');
    const proxy = gateway.indexOf('proxyTo("/api/chat", process.env.CHAT_SERVICE_URL || "http://localhost:5007")');
    assert.ok(auth > 0 && auth < send && send < general && general < proxy, "order: authenticate, send limit, general limit, proxy");
  });

  test("the send limit is 30 per minute per user", () => {
    const limiters = fs.readFileSync(
      path.join(__dirname, "..", "services", "api-gateway", "src", "middlewares", "rate-limit.middleware.ts"),
      "utf8"
    );
    const block = /export const chatMessageRateLimiter = rateLimit\(\{([\s\S]*?)\}\);/.exec(limiters)?.[1] ?? "";
    assert.match(block, /windowMs: 60 \* 1000/);
    assert.match(block, /limit: 30/);
    assert.match(block, /keyGenerator: userOrIpKey/);
    assert.match(block, /store\("chat-message"\)/);
  });
});
