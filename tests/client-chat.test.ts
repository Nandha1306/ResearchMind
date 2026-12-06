import assert from "node:assert";
import { test, describe } from "node:test";
import "./helpers/test-env"; // dead-port REDIS_URL/MONGO_URI defaults before any service code
import * as chat from "../frontend/src/utils/chat.ts";
import { chatReducer, initialChatState, type ChatState, type ChatAction } from "../frontend/src/utils/chat-state.ts";
import * as clientSchema from "../frontend/src/lib/validations/chat.schema.ts";
import * as serverSchema from "../packages/validation/schemas/chat.schema";
import { decodeCursor, encodeCursor } from "../packages/shared/http/list-page";
import { buildClientCsp, socketOriginFor } from "../frontend/csp.ts";
import type { ChatChannel, ChatMessage } from "../frontend/src/types/chat.types.ts";

/*
 * Phase 7, PR 3: the chat page's pure parts. The reducer decides what the
 * page shows when REST responses and live events arrive in any order.
 */

const WS = "a".repeat(24);
const ME = "1".repeat(24);
const ADA = "2".repeat(24);

const channel = (id: string, name: string, extra: Partial<ChatChannel> = {}): ChatChannel => ({
  _id: id,
  workspaceId: WS,
  name,
  description: "",
  createdBy: ME,
  isDefault: false,
  archivedAt: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...extra,
});

const GENERAL = channel("c".repeat(24), "general", { isDefault: true });
const PAPERS = channel("d".repeat(24), "papers");

let seq = 0;
const message = (extra: Partial<ChatMessage> = {}): ChatMessage => {
  seq++;
  const at = new Date(Date.UTC(2026, 11, 6, 9, 0, seq)).toISOString();
  return {
    _id: seq.toString(16).padStart(24, "0"),
    workspaceId: WS,
    channelId: GENERAL._id,
    authorId: ADA,
    body: `message ${seq}`,
    clientMessageId: `web:${seq}-abcdefgh`,
    reactions: [],
    editedAt: null,
    deletedAt: null,
    createdAt: at,
    updatedAt: at,
    ...extra,
  };
};

const run = (actions: ChatAction[], start: ChatState = initialChatState(WS)) => actions.reduce(chatReducer, start);
const meta = (extra = {}) => ({ limit: 50, nextCursor: null, hasMore: false, ...extra });

describe("chat helpers", () => {
  test("mergeMessages keeps one copy per id, oldest first; an older copy never undoes an edit or delete", () => {
    const a = message();
    const b = message();
    const edited = { ...a, body: "edited", editedAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:00:00.000Z" };
    assert.deepStrictEqual(chat.mergeMessages([b], [a]).map((m) => m._id), [a._id, b._id]);
    assert.strictEqual(chat.mergeMessages([edited], [a])[0].body, "edited", "a late page does not undo an edit");
    const deleted = { ...a, body: "", deletedAt: "2026-12-06T09:30:00.000Z", updatedAt: "2026-12-06T09:30:00.000Z" };
    assert.strictEqual(chat.mergeMessages([deleted], [edited])[0].deletedAt, deleted.deletedAt, "a delete always wins");
  });

  test("messageCursor is the server's cursor: after= catches up from exactly that message", () => {
    const m = message();
    assert.strictEqual(chat.messageCursor(m), encodeCursor(new Date(m.createdAt), m._id));
    assert.deepStrictEqual(decodeCursor(chat.messageCursor(m)), { createdAt: new Date(m.createdAt), id: m._id });
  });

  test("newClientMessageId is accepted by the server and new each time", () => {
    const ids = new Set(Array.from({ length: 50 }, () => chat.newClientMessageId()));
    assert.strictEqual(ids.size, 50);
    for (const id of ids) assert.ok(serverSchema.CLIENT_MESSAGE_ID_PATTERN.test(id), id);
  });

  test("the socket goes to the API's origin (the gateway); a relative API URL means the page's origin", () => {
    assert.strictEqual(chat.chatSocketUrl("http://localhost:5000/api", "http://localhost:5173"), "http://localhost:5000");
    assert.strictEqual(chat.chatSocketUrl("https://api.example.com/api/", "https://app.example.com"), "https://api.example.com");
    assert.strictEqual(chat.chatSocketUrl("/api", "https://app.example.com"), "https://app.example.com");
  });

  test("the CSP lets the page open the chat socket to the API origin", () => {
    assert.strictEqual(socketOriginFor("https://api.example.com/api"), "wss://api.example.com");
    assert.strictEqual(socketOriginFor("http://localhost:5000/api"), "ws://localhost:5000");
    assert.strictEqual(socketOriginFor("/api"), null);
    assert.match(buildClientCsp("https://api.example.com/api"), /connect-src [^;]*wss:\/\/api\.example\.com/);
  });

  test("typing: shown for 4 s, never for yourself; labels for one, two and more", () => {
    let typing = chat.addTyper({}, ADA, 1000);
    typing = chat.addTyper(typing, ME, 1000);
    assert.deepStrictEqual(chat.activeTypers(typing, 4999, ME), [ADA]);
    assert.deepStrictEqual(chat.activeTypers(typing, 5000, ME), []);
    assert.strictEqual(chat.typingLabel([]), null);
    assert.strictEqual(chat.typingLabel(["Ada"]), "Ada is typing…");
    assert.strictEqual(chat.typingLabel(["Ada", "Lin"]), "Ada and Lin are typing…");
    assert.strictEqual(chat.typingLabel(["Ada", "Lin", "Bo"]), "Ada, Lin and 1 other are typing…");
    assert.strictEqual(chat.typingLabel(["Ada", "Lin", "Bo", "Cy"]), "Ada, Lin and 2 others are typing…");
  });

  test("a block starts on another author, after 5 minutes, or around a deleted message", () => {
    const first = message({ createdAt: "2026-12-06T09:00:00.000Z" });
    const soon = message({ createdAt: "2026-12-06T09:04:59.000Z" });
    const late = message({ createdAt: "2026-12-06T09:05:00.000Z" });
    assert.strictEqual(chat.startsGroup(first, undefined), true);
    assert.strictEqual(chat.startsGroup(soon, first), false);
    assert.strictEqual(chat.startsGroup(late, first), true);
    assert.strictEqual(chat.startsGroup({ ...soon, authorId: ME }, first), true);
    assert.strictEqual(chat.startsGroup(soon, { ...first, deletedAt: first.createdAt }), true);
  });

  test("permissions mirror the server: edit = author; delete = author or owner; manage channel = creator or owner, never #general", () => {
    const mine = message({ authorId: ME });
    const theirs = message();
    assert.strictEqual(chat.canEditMessage(mine, ME, GENERAL), true);
    assert.strictEqual(chat.canEditMessage(theirs, ME, GENERAL), false);
    assert.strictEqual(chat.canEditMessage(mine, ME, { ...GENERAL, archivedAt: "2026-12-06T00:00:00.000Z" }), false);
    assert.strictEqual(chat.canEditMessage({ ...mine, deletedAt: mine.createdAt }, ME, GENERAL), false);
    assert.strictEqual(chat.canDeleteMessage(theirs, ME, false), false);
    assert.strictEqual(chat.canDeleteMessage(theirs, ME, true), true);
    assert.strictEqual(chat.canManageChannel(PAPERS, ME, false), true);
    assert.strictEqual(chat.canManageChannel({ ...PAPERS, createdBy: ADA }, ME, false), false);
    assert.strictEqual(chat.canManageChannel({ ...PAPERS, createdBy: ADA }, ME, true), true);
    assert.strictEqual(chat.canManageChannel(GENERAL, ME, true), false);
  });

  test("chatMarkdown keeps single line breaks as hard breaks, but not inside code blocks", () => {
    assert.strictEqual(chat.chatMarkdown("line one\nline two"), "line one  \nline two");
    assert.strictEqual(chat.chatMarkdown("para one\n\npara two"), "para one\n\npara two");
    const code = "```ts\nconst a = 1;\nconst b = 2;\n```";
    assert.strictEqual(chat.chatMarkdown(`look:\n${code}\nok\nbye`), `look:\n${code}\nok  \nbye`);
    assert.strictEqual(chat.chatMarkdown("single"), "single");
  });

  test("chatErrorMessage shows the server's text only for user-facing statuses", () => {
    const err = (status: number, message: string) => ({ response: { status, data: { message } } });
    assert.strictEqual(chat.chatErrorMessage(err(409, "Channel name already taken")), "Channel name already taken");
    assert.strictEqual(chat.chatErrorMessage(err(500, "MongoServerError: E11000 at ...")), "Something went wrong. Please try again.");
    assert.match(chat.chatErrorMessage(err(429, "x")), /too fast/);
    for (const status of [502, 503, 504]) {
      assert.strictEqual(chat.chatErrorMessage(err(status, "Bad gateway")), chat.CHAT_UNAVAILABLE_MESSAGE, "chat-service down");
    }
    assert.match(chat.chatErrorMessage(new Error("Network Error")), /Could not reach the server/);
  });

  test("channels: #general on top, then by name, archived last; pickChannel falls back to #general", () => {
    const archived = channel("e".repeat(24), "old", { archivedAt: "2026-12-02T00:00:00.000Z" });
    const sorted = chat.sortChannels([archived, PAPERS, channel("f".repeat(24), "alpha"), GENERAL]);
    assert.deepStrictEqual(sorted.map((c) => c.name), ["general", "alpha", "papers", "old"]);
    assert.strictEqual(chat.pickChannel(sorted, PAPERS._id), PAPERS);
    assert.strictEqual(chat.pickChannel(sorted, "nope"), GENERAL);
    assert.strictEqual(chat.pickChannel([], null), null);
  });
});

describe("chat state", () => {
  const loaded = () => run([{ type: "channelsLoaded", channels: [PAPERS, GENERAL] }]);

  test("loading channels opens #general; a later reload keeps the open channel", () => {
    let state = loaded();
    assert.strictEqual(state.channelId, GENERAL._id);
    assert.strictEqual(state.messagesStatus, "loading");
    state = run([{ type: "channelSelected", channelId: PAPERS._id }, { type: "channelsLoaded", channels: [GENERAL, PAPERS] }], state);
    assert.strictEqual(state.channelId, PAPERS._id);
  });

  test("a page for a channel the user already left is ignored", () => {
    const old = message();
    const state = run(
      [
        { type: "channelSelected", channelId: PAPERS._id },
        { type: "pageLoaded", channelId: GENERAL._id, kind: "latest", messages: [old], meta: meta() },
      ],
      loaded()
    );
    assert.deepStrictEqual(state.messages, []);
    assert.strictEqual(state.messagesStatus, "loading");
  });

  test("a live message that arrives before the first page is kept, without duplicates", () => {
    const a = message();
    const b = message();
    const state = run(
      [
        { type: "messageReceived", message: b },
        { type: "pageLoaded", channelId: GENERAL._id, kind: "latest", messages: [b, a], meta: meta({ hasMore: true, nextCursor: "x" }) },
      ],
      loaded()
    );
    assert.deepStrictEqual(state.messages.map((m) => m._id), [a._id, b._id]);
    assert.strictEqual(state.hasOlder, true);
    assert.strictEqual(state.olderCursor, "x");
  });

  test("a live message of another channel is not shown", () => {
    const state = run([{ type: "messageReceived", message: message({ channelId: PAPERS._id }) }], loaded());
    assert.deepStrictEqual(state.messages, []);
  });

  test("own send: pending until confirmed by the response or by the live event, whichever comes first", () => {
    const pending = { clientMessageId: "web:abc-12345678", channelId: GENERAL._id, body: "hi", createdAt: "2026-12-06T09:00:00.000Z" };
    let state = run([{ type: "pendingAdded", pending }], loaded());
    assert.strictEqual(state.pending[0].status, "sending");
    state = run([{ type: "pendingFailed", clientMessageId: pending.clientMessageId, error: "Not sent." }], state);
    assert.strictEqual(state.pending[0].status, "failed");
    state = run([{ type: "pendingRetried", clientMessageId: pending.clientMessageId }], state);
    assert.strictEqual(state.pending[0].status, "sending");
    const confirmed = message({ authorId: ME, body: "hi", clientMessageId: pending.clientMessageId });
    state = run([{ type: "messageReceived", message: confirmed }, { type: "messageReceived", message: confirmed }], state);
    assert.deepStrictEqual(state.pending, []);
    assert.strictEqual(state.messages.length, 1, "the echo of the own message is merged, not doubled");
  });

  test("a send confirmed after the user switched channel still clears its pending entry", () => {
    const pending = { clientMessageId: "web:xyz-12345678", channelId: GENERAL._id, body: "hi", createdAt: "2026-12-06T09:00:00.000Z" };
    const state = run(
      [
        { type: "pendingAdded", pending },
        { type: "channelSelected", channelId: PAPERS._id },
        { type: "messageReceived", message: message({ clientMessageId: pending.clientMessageId }) },
      ],
      loaded()
    );
    assert.deepStrictEqual(state.pending, []);
    assert.deepStrictEqual(state.messages, []);
  });

  test("reactions, edits and deletes arriving live update the open channel", () => {
    const a = message();
    let state = run([{ type: "pageLoaded", channelId: GENERAL._id, kind: "latest", messages: [a], meta: meta() }], loaded());
    state = run([{ type: "reactionsUpdated", update: { _id: a._id, channelId: GENERAL._id, reactions: [{ emoji: "👍", userIds: [ME] }] } }], state);
    assert.deepStrictEqual(state.messages[0].reactions, [{ emoji: "👍", userIds: [ME] }]);
    const later = "2026-12-06T12:00:00.000Z";
    state = run([{ type: "messageReceived", message: { ...a, body: "", reactions: [], deletedAt: later, updatedAt: later } }], state);
    assert.strictEqual(state.messages[0].deletedAt, later);
    state = run([{ type: "reactionsUpdated", update: { _id: a._id, channelId: GENERAL._id, reactions: [{ emoji: "🎉", userIds: [ADA] }] } }], state);
    assert.deepStrictEqual(state.messages[0].reactions, [], "a deleted message takes no reactions");
  });

  test("older pages prepend; catch-up pages merge without touching the older cursor", () => {
    const [a, b, c] = [message(), message(), message()];
    let state = run(
      [{ type: "pageLoaded", channelId: GENERAL._id, kind: "latest", messages: [b], meta: meta({ hasMore: true, nextCursor: "older" }) }],
      loaded()
    );
    state = run([{ type: "olderRequested" }], state);
    assert.strictEqual(state.loadingOlder, true);
    state = run([{ type: "pageLoaded", channelId: GENERAL._id, kind: "older", messages: [a], meta: meta() }], state);
    assert.deepStrictEqual(state.messages.map((m) => m._id), [a._id, b._id]);
    assert.strictEqual(state.hasOlder, false);
    state = run([{ type: "pageLoaded", channelId: GENERAL._id, kind: "after", messages: [c], meta: meta({ hasMore: true, nextCursor: "n" }) }], state);
    assert.deepStrictEqual(state.messages.map((m) => m._id), [a._id, b._id, c._id]);
    assert.strictEqual(state.hasOlder, false);
  });

  test("typing: only in the open channel; posting or 4 s of silence clears it", () => {
    let state = run(
      [
        { type: "typingReceived", channelId: GENERAL._id, userId: ADA, at: 1000 },
        { type: "typingReceived", channelId: PAPERS._id, userId: ME, at: 1000 },
      ],
      loaded()
    );
    assert.deepStrictEqual(Object.keys(state.typing), [ADA]);
    assert.strictEqual(run([{ type: "typingExpired", now: 4999 }], state).typing[ADA], 1000);
    assert.deepStrictEqual(run([{ type: "typingExpired", now: 5000 }], state).typing, {});
    state = run([{ type: "messageReceived", message: message({ authorId: ADA }) }], state);
    assert.deepStrictEqual(state.typing, {});
  });

  test("presence: snapshot on join, then each change; a channel of another workspace is ignored", () => {
    let state = run([{ type: "presenceSnapshot", online: [ADA, ADA] }, { type: "presenceChanged", userId: ME, online: true }], loaded());
    assert.deepStrictEqual(state.online, [ADA, ME]);
    state = run([{ type: "presenceChanged", userId: ADA, online: false }], state);
    assert.deepStrictEqual(state.online, [ME]);
    const foreign = channel("9".repeat(24), "elsewhere", { workspaceId: "b".repeat(24) });
    assert.strictEqual(run([{ type: "channelUpserted", channel: foreign }], state).channels.length, 2);
  });

  test("switching workspace starts over but keeps the connection state", () => {
    const state = run(
      [{ type: "connectionChanged", connection: "live" }, { type: "actionErrorSet", error: "x" }, { type: "reset", workspaceId: "b".repeat(24) }],
      loaded()
    );
    assert.strictEqual(state.connection, "live");
    assert.deepStrictEqual(state.channels, []);
    assert.strictEqual(state.actionError, null);
  });
});

describe("chat validation parity (client mirror = server schema)", () => {
  test("limits are the same numbers", () => {
    assert.strictEqual(clientSchema.MAX_MESSAGE_LENGTH, serverSchema.MAX_MESSAGE_LENGTH);
    assert.strictEqual(clientSchema.MAX_CHANNEL_NAME_LENGTH, serverSchema.MAX_CHANNEL_NAME_LENGTH);
    assert.strictEqual(clientSchema.MAX_CHANNEL_DESCRIPTION_LENGTH, serverSchema.MAX_CHANNEL_DESCRIPTION_LENGTH);
    assert.strictEqual(clientSchema.CHANNEL_NAME_PATTERN.source, serverSchema.CHANNEL_NAME_PATTERN.source);
  });

  test("channel names and message bodies get the same verdict on both sides", () => {
    const names = ["papers", "Week-3", " research-papers ", "", "a--b", "-a", "a_b", "x".repeat(80), "x".repeat(81), "naïve"];
    for (const name of names) {
      const server = serverSchema.createChannelSchema.safeParse({ name }).success;
      assert.strictEqual(clientSchema.channelNameError(name) === null, server, JSON.stringify(name));
    }
    const bodies = ["hi", "   ", "", "x".repeat(4000), "x".repeat(4001), "  padded  "];
    for (const body of bodies) {
      const server = serverSchema.editMessageSchema.safeParse({ body }).success;
      assert.strictEqual(clientSchema.messageBodyError(body) === null, server, `body of length ${body.length}`);
    }
  });

  test("suggestChannelName turns what people type into a valid name", () => {
    assert.strictEqual(clientSchema.suggestChannelName("Research Papers"), "research-papers");
    assert.strictEqual(clientSchema.suggestChannelName("#week_3  notes"), "week-3-notes");
    assert.strictEqual(clientSchema.channelNameError(clientSchema.suggestChannelName("Lab Meeting")), null);
  });
});
