import assert from "node:assert";
import { test, describe } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import "./helpers/test-env"; // dead-port REDIS_URL/MONGO_URI defaults before any service code
import * as chat from "../frontend/src/utils/chat.ts";
import * as mentions from "../frontend/src/utils/chat-mentions.ts";
import { plainMarkdownOptions } from "../frontend/src/components/ui/markdown-options.ts";
import { chatReducer, initialChatState, type ChatState, type ChatAction } from "../frontend/src/utils/chat-state.ts";
import * as clientSchema from "../frontend/src/lib/validations/chat.schema.ts";
import * as serverSchema from "../packages/validation/schemas/chat.schema";
import { decodeCursor, encodeCursor } from "../packages/shared/http/list-page";
import { buildClientCsp, socketOriginFor } from "../frontend/csp.ts";
import type { ChatChannel, ChatMessage } from "../frontend/src/types/chat.types.ts";

/*
 * Phase 7, PR 3, PR 4 (private groups, DMs, unread) and PR 5 (@mentions,
 * agent-posted messages): the chat page's pure parts. The reducer decides what the page shows when REST responses and live
 * events arrive in any order.
 */

const WS = "a".repeat(24);
const ME = "1".repeat(24);
const ADA = "2".repeat(24);

const channel = (id: string, name: string, extra: Partial<ChatChannel> = {}): ChatChannel => ({
  _id: id,
  workspaceId: WS,
  name,
  type: "public",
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
const BOB = "3".repeat(24);
const GROUP = channel("7".repeat(24), "design-team", { type: "private", createdBy: ADA, memberIds: [ADA, ME] });
const DM = channel("8".repeat(24), `dm-${ME}-${ADA}`, { type: "dm", createdBy: ME, memberIds: [ME, ADA] });
const names: Record<string, string> = { [ME]: "Me", [ADA]: "Ada", [BOB]: "Bob" };
const nameOf = (id: string) => names[id] ?? "Member";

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

  test("private groups and direct messages: the owner has no say; a group's admin moderates; a DM only its authors", () => {
    const adas = message({ authorId: ADA });
    const mine = message({ authorId: ME });
    const legacy = { ...PAPERS, type: undefined } as unknown as ChatChannel;
    assert.strictEqual(chat.channelTypeOf(legacy), "public", "stored before PR 4: public");
    assert.strictEqual(chat.canDeleteMessage(adas, ME, true, legacy), true);
    // Private group: its admin (creator) deletes anyone's; the workspace owner does not.
    assert.strictEqual(chat.canDeleteMessage(adas, ME, true, GROUP), false);
    assert.strictEqual(chat.canDeleteMessage(mine, ADA, false, GROUP), true);
    assert.strictEqual(chat.canDeleteMessage(mine, ME, false, GROUP), true);
    // DM: only the author.
    assert.strictEqual(chat.canDeleteMessage(adas, ME, true, DM), false);
    assert.strictEqual(chat.canDeleteMessage(mine, ME, false, DM), true);
    // Manage: the group's admin only; a DM never.
    assert.strictEqual(chat.canManageChannel(GROUP, ME, true), false);
    assert.strictEqual(chat.canManageChannel(GROUP, ADA, false), true);
    assert.strictEqual(chat.canManageChannel(DM, ME, true), false);
  });

  test("titles: a DM is named after the other person; public channels get a #", () => {
    assert.strictEqual(chat.dmPartnerId(DM, ME), ADA);
    assert.strictEqual(chat.dmPartnerId(DM, ADA), ME);
    assert.strictEqual(chat.channelTitle(DM, ME, nameOf), "Ada");
    assert.strictEqual(chat.channelReference(DM, ME, nameOf), "Ada");
    assert.strictEqual(chat.channelReference(GROUP, ME, nameOf), "design-team");
    assert.strictEqual(chat.channelReference(PAPERS, ME, nameOf), "#papers");
  });

  test("sidebar sections: channels, groups, DMs by the person's name; archived apart (never DMs)", () => {
    const dmBob = channel("9".repeat(24), `dm-${ME}-${BOB}`, { type: "dm", memberIds: [ME, BOB] });
    const oldGroup = channel("6".repeat(24), "old-group", { type: "private", memberIds: [ME], archivedAt: "2026-12-02T00:00:00.000Z" });
    const s = chat.channelSections([dmBob, GROUP, PAPERS, DM, oldGroup, GENERAL], ME, nameOf);
    assert.deepStrictEqual(s.channels.map((c) => c.name), ["general", "papers"]);
    assert.deepStrictEqual(s.groups.map((c) => c.name), ["design-team"]);
    assert.deepStrictEqual(s.directMessages.map((c) => chat.channelTitle(c, ME, nameOf)), ["Ada", "Bob"]);
    assert.deepStrictEqual(s.archived.map((c) => c.name), ["old-group"]);
  });

  test("unread badge: nothing for 0, the number up to 99, then 99+", () => {
    assert.strictEqual(chat.unreadBadge(undefined), null);
    assert.strictEqual(chat.unreadBadge(0), null);
    assert.strictEqual(chat.unreadBadge(7), "7");
    assert.strictEqual(chat.unreadBadge(99), "99");
    assert.strictEqual(chat.unreadBadge(100), "99+");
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

describe("@mentions (PR 5)", () => {
  const people = [
    { userId: ADA, label: "Ada Lovelace" },
    { userId: BOB, label: "Bob" },
    { userId: "4".repeat(24), label: "Bob Marley" },
  ];

  test("the picker opens after @ at a word start, follows the typed name, and closes on a new line or an e-mail", () => {
    assert.deepStrictEqual(mentions.mentionQueryAt("hi @ad", 6), { start: 3, query: "ad" });
    assert.deepStrictEqual(mentions.mentionQueryAt("@", 1), { start: 0, query: "" });
    assert.deepStrictEqual(mentions.mentionQueryAt("(@Ada Lo", 8), { start: 1, query: "Ada Lo" });
    assert.strictEqual(mentions.mentionQueryAt("mail a@b", 8), null, "e-mail address");
    assert.strictEqual(mentions.mentionQueryAt("@ada\nnext", 9), null);
    assert.strictEqual(mentions.mentionQueryAt("@ ada", 5), null);
    assert.strictEqual(mentions.mentionQueryAt("no at sign", 4), null);
    assert.deepStrictEqual(mentions.filterMentionPeople(people, "bo").map((p) => p.label), ["Bob", "Bob Marley"]);
    assert.deepStrictEqual(mentions.filterMentionPeople(people, "mar").map((p) => p.label), ["Bob Marley"], "any word of the name");
    assert.deepStrictEqual(mentions.filterMentionPeople(people, "love").map((p) => p.label), ["Ada Lovelace"]);
  });

  test("picking replaces the typed @query; sending turns picked names into tokens, longest first; typed or edited names stay text", () => {
    assert.deepStrictEqual(mentions.insertMention("hi @ad thanks", 3, 6, "Ada Lovelace"), { text: "hi @Ada Lovelace thanks", caret: 17 });
    const picked = [people[1], people[2], people[0]];
    assert.strictEqual(
      mentions.encodeMentions("@Bob Marley and @Bob, also @Ada Lovelace. Not @Bobby or bob@x.org", picked),
      `<@${"4".repeat(24)}> and <@${BOB}>, also <@${ADA}>. Not @Bobby or bob@x.org`
    );
    assert.strictEqual(mentions.encodeMentions("@Ada Lovelace", []), "@Ada Lovelace", "typing a name without picking it mentions nobody");
    assert.strictEqual(mentions.encodeMentions("@Ada Love", [people[0]]), "@Ada Love", "edited after picking: plain text");
  });

  test("editing: tokens become @Name and come back unchanged; pending and plain text show names", () => {
    const body = `hi <@${ADA}> and <@${ADA}> and <@${"9".repeat(24)}>`;
    const decoded = mentions.decodeMentions(body, nameOf);
    assert.strictEqual(decoded.text, "hi @Ada and @Ada and @Member");
    assert.deepStrictEqual(decoded.picked.map((p) => p.userId), [ADA, "9".repeat(24)]);
    assert.strictEqual(mentions.encodeMentions(decoded.text, decoded.picked), body);
    assert.strictEqual(mentions.mentionsAsText(`ping <@${ADA}>`, nameOf), "ping @Ada");
  });

  test("who can be mentioned: everyone who can see the conversation, never yourself", () => {
    const members = [ME, ADA, BOB].map((userId) => ({ userId, name: names[userId], email: "" }));
    assert.deepStrictEqual(mentions.mentionPeople(PAPERS, members as never, ME, nameOf).map((p) => p.label), ["Ada", "Bob"]);
    assert.deepStrictEqual(mentions.mentionPeople(GROUP, members as never, ME, nameOf).map((p) => p.label), ["Ada"]);
    assert.deepStrictEqual(mentions.mentionPeople(DM, members as never, ME, nameOf).map((p) => p.label), ["Ada"]);
    assert.deepStrictEqual(mentions.mentionPeople(null, members as never, ME, nameOf), []);
  });

  test("rendered: a token becomes an @Name chip (highlighted for you), never a link or HTML; code keeps the token", () => {
    const render = (md: string) =>
      renderToStaticMarkup(
        React.createElement(
          ReactMarkdown,
          { ...plainMarkdownOptions, remarkPlugins: [...(plainMarkdownOptions.remarkPlugins ?? []), [mentions.remarkMentions, { nameOf, selfId: ME }]] } as never,
          md
        )
      );
    const html = render(`**hey** <@${ADA}>, see <@${ME}>; \`<@${ADA}>\``);
    assert.match(html, /<strong>hey<\/strong> <span class="chat-mention">@Ada<\/span>, see <span class="chat-mention chat-mention-self">@Me<\/span>;/);
    assert.match(html, new RegExp(`<code>&lt;@${ADA}&gt;</code>`));
    assert.doesNotMatch(html, /<a /);
    assert.match(render("<@zz> stays"), /&lt;@zz&gt; stays/);
  });

  test("an agent-posted message starts its own block; the row label counts unread and mentions", () => {
    const first = message({ authorId: ME });
    const agentPost = message({ authorId: ME, via: "agent" });
    assert.strictEqual(chat.startsGroup(agentPost, first), true);
    assert.strictEqual(chat.startsGroup(message({ authorId: ME }), agentPost), true);
    assert.strictEqual(chat.unreadLabel("papers", 3, 1), "papers, 3 unread, 1 mention");
    assert.strictEqual(chat.unreadLabel("papers", 120, 2), "papers, 99+ unread, 2 mentions");
    assert.strictEqual(chat.unreadLabel("papers", 0, 0), undefined);
  });

  test("the sidebar's Team Chat totals add up every channel's unread messages and mentions", () => {
    const channels = [
      channel("c1", "general", { unreadCount: 3, mentionCount: 1 }),
      channel("c2", "papers"),
      channel("c3", "lab", { unreadCount: 120, mentionCount: 0 }),
    ];
    assert.deepStrictEqual(chat.unreadTotals(channels), { unread: 123, mentions: 1 });
    assert.deepStrictEqual(chat.unreadTotals([]), { unread: 0, mentions: 0 });
    assert.strictEqual(chat.sumCounts({ c1: 2, c3: 5 }), 7);
    assert.strictEqual(chat.sumCounts({}), 0);
    assert.strictEqual(chat.unreadBadge(chat.unreadTotals(channels).unread), "99+");
  });

  test("client and server agree on mention tokens and the limit", () => {
    const body = `<@${ADA.toUpperCase()}> <@${BOB}> <@${ADA}>`;
    assert.deepStrictEqual(clientSchema.extractMentionIds(body), serverSchema.extractMentionIds(body));
    assert.strictEqual(clientSchema.MAX_MENTIONS_PER_MESSAGE, serverSchema.MAX_MENTIONS_PER_MESSAGE);
    assert.strictEqual(clientSchema.AGENT_CLIENT_MESSAGE_PREFIX, serverSchema.AGENT_CLIENT_MESSAGE_PREFIX);
    const many = Array.from({ length: 21 }, (_, i) => `<@${i.toString(16).padStart(24, "0")}>`).join(" ");
    assert.strictEqual(clientSchema.messageBodyError(many), "A message can mention at most 20 people");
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

  test("unread: counts from the list, not for the open channel; opening a channel clears it", () => {
    const state = run([{ type: "channelsLoaded", channels: [{ ...PAPERS, unreadCount: 3 }, { ...GENERAL, unreadCount: 5 }, { ...DM, unreadCount: 0 }] }]);
    assert.strictEqual(state.channelId, GENERAL._id);
    assert.deepStrictEqual(state.unread, { [PAPERS._id]: 3 }, "#general is open, so it is being read");
    const opened = run([{ type: "channelSelected", channelId: PAPERS._id }], state);
    assert.deepStrictEqual(opened.unread, {});
  });

  test("activity: +1 for another channel; never for the open one or your own message; read on another tab clears", () => {
    const activity = (extra = {}) => ({
      workspaceId: WS,
      channelId: DM._id,
      messageId: "f".repeat(24),
      authorId: ADA,
      createdAt: "2026-12-06T09:00:00.000Z",
      ...extra,
    });
    let state = run([{ type: "channelsLoaded", channels: [GENERAL, PAPERS, DM] }]);
    state = run(
      [
        { type: "activityReceived", activity: activity(), selfId: ME },
        { type: "activityReceived", activity: activity(), selfId: ME },
        { type: "activityReceived", activity: activity({ authorId: ME }), selfId: ME },
        { type: "activityReceived", activity: activity({ channelId: GENERAL._id }), selfId: ME },
        { type: "activityReceived", activity: activity({ workspaceId: "b".repeat(24) }), selfId: ME },
      ],
      state
    );
    assert.deepStrictEqual(state.unread, { [DM._id]: 2 });
    state = run([{ type: "channelRead", channelId: DM._id }], state);
    assert.deepStrictEqual(state.unread, {});
    assert.strictEqual(run([{ type: "channelRead", channelId: DM._id }], state), state, "nothing to clear: same state");
  });

  test("removed from a group: it disappears; if it was open, #general opens and the user is told", () => {
    let state = run([{ type: "channelsLoaded", channels: [GENERAL, { ...GROUP, unreadCount: 2 }, PAPERS] }]);
    const elsewhere = run([{ type: "channelRemoved", channelId: GROUP._id, workspaceId: WS }], state);
    assert.deepStrictEqual(elsewhere.channels.map((c) => c._id), [GENERAL._id, PAPERS._id]);
    assert.deepStrictEqual(elsewhere.unread, {});
    assert.strictEqual(elsewhere.actionError, null);

    state = run([{ type: "channelSelected", channelId: GROUP._id }], state);
    state = run([{ type: "channelRemoved", channelId: GROUP._id, workspaceId: WS }], state);
    assert.strictEqual(state.channelId, GENERAL._id);
    assert.strictEqual(state.messagesStatus, "loading");
    assert.match(state.actionError ?? "", /no longer in that group/);
    assert.strictEqual(run([{ type: "channelRemoved", channelId: PAPERS._id, workspaceId: "b".repeat(24) }], state).channels.length, 2);
  });

  test("mentions: counted from the list and from live activity (only when you are mentioned); opening or reading clears them", () => {
    let state = run([{ type: "channelsLoaded", channels: [GENERAL, { ...PAPERS, unreadCount: 4, mentionCount: 1 }, DM] }]);
    assert.deepStrictEqual(state.mentions, { [PAPERS._id]: 1 });
    const activity = (extra = {}) => ({ workspaceId: WS, channelId: DM._id, messageId: "f".repeat(24), authorId: ADA, createdAt: "2026-12-07T09:00:00.000Z", ...extra });
    state = run(
      [
        { type: "activityReceived", activity: activity({ mentionIds: [ME] }), selfId: ME },
        { type: "activityReceived", activity: activity({ mentionIds: [BOB] }), selfId: ME },
        { type: "activityReceived", activity: activity(), selfId: ME },
      ],
      state
    );
    assert.deepStrictEqual(state.unread[DM._id], 3);
    assert.deepStrictEqual(state.mentions[DM._id], 1);
    state = run([{ type: "channelRead", channelId: DM._id }], state);
    assert.strictEqual(state.mentions[DM._id], undefined);
    state = run([{ type: "channelSelected", channelId: PAPERS._id }], state);
    assert.deepStrictEqual(state.mentions, {});
  });

  test("mention notice: shown for another channel of this workspace; opening that channel or dismissing clears it", () => {
    const notice = (extra = {}) => ({ workspaceId: WS, channelId: PAPERS._id, messageId: "f".repeat(24), authorId: ADA, createdAt: "2026-12-07T09:00:00.000Z", ...extra });
    let state = run([{ type: "channelsLoaded", channels: [GENERAL, PAPERS] }]);
    assert.strictEqual(run([{ type: "mentionReceived", notice: notice({ channelId: GENERAL._id }) }], state).mentionNotice, null, "already open");
    assert.strictEqual(run([{ type: "mentionReceived", notice: notice({ workspaceId: "b".repeat(24) }) }], state).mentionNotice, null);
    state = run([{ type: "mentionReceived", notice: notice() }], state);
    assert.strictEqual(state.mentionNotice?.channelId, PAPERS._id);
    assert.strictEqual(run([{ type: "mentionNoticeDismissed" }], state).mentionNotice, null);
    assert.strictEqual(run([{ type: "channelSelected", channelId: PAPERS._id }], state).mentionNotice, null);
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
