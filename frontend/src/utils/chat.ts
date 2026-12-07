import type { ChatChannel, ChatMessage, ChatReaction } from "../types/chat.types";

/*
 * Team chat helpers (Phase 7). Framework-free so they can be unit-tested
 * (tests/client-chat.test.ts).
 */

/** Oldest first, ties broken by id: the order the server pages in. */
export const compareMessages = (a: ChatMessage, b: ChatMessage): number => {
  const byTime = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (byTime !== 0) return byTime;
  return a._id < b._id ? -1 : a._id > b._id ? 1 : 0;
};

/** The later of two versions of a message: deletions and edits win over older copies. */
const newerVersion = (current: ChatMessage, incoming: ChatMessage): ChatMessage => {
  if (current.deletedAt && !incoming.deletedAt) return current;
  if (incoming.deletedAt && !current.deletedAt) return incoming;
  return Date.parse(incoming.updatedAt) >= Date.parse(current.updatedAt) ? incoming : current;
};

/**
 * Add or replace messages (a page, a live event, a send's response), keeping
 * one copy per id, oldest first. A copy older than the one held is ignored,
 * so a late page cannot undo an edit or a delete that arrived live.
 */
export const mergeMessages = (existing: readonly ChatMessage[], incoming: readonly ChatMessage[]): ChatMessage[] => {
  if (incoming.length === 0) return existing as ChatMessage[];
  const byId = new Map(existing.map((m) => [m._id, m]));
  for (const message of incoming) {
    const current = byId.get(message._id);
    byId.set(message._id, current ? newerVersion(current, message) : message);
  }
  return [...byId.values()].sort(compareMessages);
};

/** Replace the reactions of one message (`reaction:updated`). */
export const applyReactions = (
  messages: readonly ChatMessage[],
  update: { _id: string; reactions: ChatReaction[] }
): ChatMessage[] =>
  messages.map((m) => (m._id === update._id && !m.deletedAt ? { ...m, reactions: update.reactions } : m));

/**
 * The paging cursor of a message, as the server builds it
 * (packages/shared/http/list-page.ts: base64url of `<createdAt ISO>|<_id>`).
 * Used for `after=` when catching up after a reconnect.
 */
export const messageCursor = (message: Pick<ChatMessage, "createdAt" | "_id">): string => {
  const raw = `${new Date(message.createdAt).toISOString()}|${message._id}`;
  const base64 = btoa(raw);
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** A fresh id for one send: a retry of the same send reuses it, so nothing is posted twice. */
export const newClientMessageId = (): string => {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `web:${random}`;
};

/**
 * The URL the Socket.IO client connects to: the API's origin (the gateway).
 * A relative API URL means the app and the API share an origin.
 */
export const chatSocketUrl = (apiUrl: string, pageOrigin: string): string => {
  if (/^https?:\/\//i.test(apiUrl)) return new URL(apiUrl).origin;
  return pageOrigin;
};

/** Who is typing, with the time each was last seen typing. */
export type TypingMap = Readonly<Record<string, number>>;

/** How long a "typing" signal is shown without a new one (the server passes one on at most every 2 s). */
export const TYPING_DISPLAY_MS = 4000;

/** How often the composer tells the others that the user is typing. */
export const TYPING_SEND_INTERVAL_MS = 2000;

export const addTyper = (typing: TypingMap, userId: string, now: number): TypingMap => ({ ...typing, [userId]: now });

export const removeTyper = (typing: TypingMap, userId: string): TypingMap => {
  if (!(userId in typing)) return typing;
  const next = { ...typing };
  delete next[userId];
  return next;
};

/** Ids still typing at `now`, the current user excluded. */
export const activeTypers = (typing: TypingMap, now: number, selfId: string | null | undefined): string[] =>
  Object.entries(typing)
    .filter(([userId, at]) => userId !== selfId && now - at < TYPING_DISPLAY_MS)
    .map(([userId]) => userId);

/** "Ada is typing…", "Ada and Lin are typing…", "Ada, Lin and 2 others are typing…". */
export const typingLabel = (names: readonly string[]): string | null => {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  const others = names.length - 2;
  return `${names[0]}, ${names[1]} and ${others} ${others === 1 ? "other" : "others"} are typing…`;
};

/** Messages by the same author less than this apart are shown under one header. */
export const GROUP_WINDOW_MS = 5 * 60 * 1000;

/** Does `message` start a new block (author and time shown) after `previous`? An agent-posted message always does (its "via AI Agent" tag is in the header). */
export const startsGroup = (message: ChatMessage, previous: ChatMessage | undefined): boolean => {
  if (!previous) return true;
  if (previous.authorId !== message.authorId) return true;
  if (previous.via !== message.via) return true;
  if (previous.deletedAt || message.deletedAt) return true;
  if (dayKey(previous.createdAt) !== dayKey(message.createdAt)) return true;
  return Date.parse(message.createdAt) - Date.parse(previous.createdAt) >= GROUP_WINDOW_MS;
};

/** Local calendar day of a timestamp, for day separators. */
export const dayKey = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/** "Today", "Yesterday" or a date, for the separator above a day's first message. */
export const dayLabel = (iso: string, now: Date = new Date()): string => {
  const day = new Date(iso);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const that = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const diffDays = Math.round((today.getTime() - that.getTime()) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(day.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
};

/** Only the author edits a message, and not once it is deleted or the channel is archived. */
export const canEditMessage = (
  message: ChatMessage,
  userId: string | null | undefined,
  channel: ChatChannel | null | undefined
): boolean => Boolean(userId && message.authorId === userId && !message.deletedAt && !channel?.archivedAt);

/** Channels stored before private groups existed have no type: they are public. */
export const channelTypeOf = (channel: Pick<ChatChannel, "type"> | null | undefined) => channel?.type ?? "public";

/**
 * Who deletes a message, as the server decides: its author; in a public
 * channel also the workspace owner; in a private group also its admin; in a
 * direct message nobody else.
 */
export const canDeleteMessage = (
  message: ChatMessage,
  userId: string | null | undefined,
  isOwner: boolean,
  channel?: Pick<ChatChannel, "type" | "createdBy"> | null
): boolean => {
  if (!userId || message.deletedAt) return false;
  if (message.authorId === userId) return true;
  const type = channelTypeOf(channel);
  if (type === "public") return isOwner;
  if (type === "private") return channel?.createdBy === userId;
  return false;
};

/**
 * Rename, describe, archive: a public channel's creator or the workspace
 * owner (never #general); a private group's admin only; never a direct message.
 */
export const canManageChannel = (
  channel: ChatChannel | null | undefined,
  userId: string | null | undefined,
  isOwner: boolean
): boolean => {
  if (!channel || !userId || channel.isDefault) return false;
  const type = channelTypeOf(channel);
  if (type === "dm") return false;
  if (type === "private") return channel.createdBy === userId;
  return channel.createdBy === userId || isOwner;
};

/** The other person in a direct message (yourself for a note-to-self, which the server does not allow). */
export const dmPartnerId = (channel: Pick<ChatChannel, "memberIds">, selfId: string | null | undefined): string | null =>
  channel.memberIds?.find((id) => id !== selfId) ?? channel.memberIds?.[0] ?? null;

/** How a channel is named in lists and headers: "general", "design-team", or the other person's name. */
export const channelTitle = (
  channel: ChatChannel,
  selfId: string | null | undefined,
  nameOf: (userId: string) => string
): string => {
  if (channelTypeOf(channel) !== "dm") return channel.name;
  const partner = dmPartnerId(channel, selfId);
  return partner ? nameOf(partner) : "Direct message";
};

/** "#general", "design-team" or "Ada": for "Message …" placeholders. */
export const channelReference = (
  channel: ChatChannel,
  selfId: string | null | undefined,
  nameOf: (userId: string) => string
): string => {
  const type = channelTypeOf(channel);
  const title = channelTitle(channel, selfId, nameOf);
  return type === "public" ? `#${title}` : title;
};

/** The sidebar's sections. Archived channels and groups are listed apart; direct messages by name. */
export const channelSections = (
  channels: readonly ChatChannel[],
  selfId: string | null | undefined,
  nameOf: (userId: string) => string
) => {
  const open = channels.filter((c) => !c.archivedAt);
  const byTitle = (a: ChatChannel, b: ChatChannel) =>
    channelTitle(a, selfId, nameOf).localeCompare(channelTitle(b, selfId, nameOf));
  return {
    channels: sortChannels(open.filter((c) => channelTypeOf(c) === "public")),
    groups: open.filter((c) => channelTypeOf(c) === "private").sort(byTitle),
    directMessages: open.filter((c) => channelTypeOf(c) === "dm").sort(byTitle),
    archived: sortChannels(channels.filter((c) => c.archivedAt && channelTypeOf(c) !== "dm")),
  };
};

/** A channel row's label for screen readers: "papers, 3 unread, 1 mention". */
export const unreadLabel = (title: string, unread: number | undefined, mentions: number | undefined): string | undefined => {
  const parts = [title];
  const u = unreadBadge(unread);
  const m = unreadBadge(mentions);
  if (u) parts.push(`${u} unread`);
  if (m) parts.push(`${m} ${mentions === 1 ? "mention" : "mentions"}`);
  return parts.length > 1 ? parts.join(", ") : undefined;
};

/** The badge text for an unread count: nothing, "3", or "99+". */
export const unreadBadge = (count: number | undefined): string | null =>
  !count || count <= 0 ? null : count > 99 ? "99+" : String(count);

/**
 * A message body as Markdown that keeps the writer's line breaks: in chat,
 * Shift+Enter means a new line, but Markdown joins single lines into one
 * paragraph. Each single newline outside fenced code becomes a hard break
 * ("two spaces + newline"); blank lines still separate paragraphs, and code
 * blocks are left alone.
 */
export const chatMarkdown = (body: string): string =>
  body
    .split(/(^```[^\n]*\n[\s\S]*?^```[ \t]*$)/m)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(/([^\n])\n(?=[^\n])/g, "$1  \n")))
    .join("");

/** Has the current user reacted with this emoji? */
export const hasReacted = (reaction: ChatReaction, userId: string | null | undefined): boolean =>
  Boolean(userId && reaction.userIds.includes(userId));

/** Quick reactions offered on every message. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "✅"] as const;

/** Channels to list: active first (#general on top, as the server sorts), then archived. */
export const sortChannels = (channels: readonly ChatChannel[]): ChatChannel[] => {
  const byName = (a: ChatChannel, b: ChatChannel) =>
    Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name);
  return [
    ...channels.filter((c) => !c.archivedAt).sort(byName),
    ...channels.filter((c) => c.archivedAt).sort(byName),
  ];
};

/** Add or replace a channel (`channel:created`, `channel:updated`, a create's response). */
export const upsertChannel = (channels: readonly ChatChannel[], channel: ChatChannel): ChatChannel[] =>
  sortChannels([...channels.filter((c) => c._id !== channel._id), channel]);

/** The channel to open: the one asked for if it exists, else #general, else the first one. */
export const pickChannel = (channels: readonly ChatChannel[], wanted: string | null | undefined): ChatChannel | null =>
  channels.find((c) => c._id === wanted) ?? channels.find((c) => c.isDefault) ?? channels[0] ?? null;

/** Online user ids after a `presence` event. */
export const applyPresence = (online: readonly string[], userId: string, isOnline: boolean): string[] => {
  const without = online.filter((id) => id !== userId);
  return isOnline ? [...without, userId] : without;
};

/** The gateway could not reach chat-service (502/503/504). */
export const CHAT_UNAVAILABLE_MESSAGE = "Team chat is not reachable right now. Please try again in a moment.";

/**
 * What to tell the user about a failed chat request. Server messages are
 * shown for the statuses whose message is meant for the user (validation,
 * conflicts, permissions); anything else gets a fixed text.
 */
export const chatErrorMessage = (error: unknown, fallback = "Something went wrong. Please try again."): string => {
  const response = (error as { response?: { status?: number; data?: { message?: unknown } } } | null)?.response;
  const status = response?.status;
  const message = typeof response?.data?.message === "string" ? response.data.message : null;
  if (!response) return "Could not reach the server. Check your connection and try again.";
  if (status === 429) return "You're sending too fast. Please wait a moment and try again.";
  if (status === 502 || status === 503 || status === 504) return CHAT_UNAVAILABLE_MESSAGE;
  if (message && status !== undefined && [400, 403, 404, 409, 413].includes(status)) return message;
  return fallback;
};

export interface ChatUnreadTotals {
  unread: number;
  mentions: number;
}

/** Unread messages and mentions across a workspace's channels, from the channel list. */
export const unreadTotals = (channels: ChatChannel[]): ChatUnreadTotals =>
  channels.reduce<ChatUnreadTotals>(
    (sum, c) => ({ unread: sum.unread + (c.unreadCount ?? 0), mentions: sum.mentions + (c.mentionCount ?? 0) }),
    { unread: 0, mentions: 0 }
  );

/** The same totals from the Team Chat page's live per-channel counts. */
export const sumCounts = (counts: Record<string, number>): number =>
  Object.values(counts).reduce((sum, n) => sum + n, 0);
