import type {
  ChatActivity,
  ChatChannel,
  ChatConnectionState,
  ChatMentionNotice,
  ChatMessage,
  ChatPageMeta,
  ChatReactionUpdate,
} from "../types/chat.types";
import {
  addTyper,
  applyPresence,
  applyReactions,
  mergeMessages,
  pickChannel,
  removeTyper,
  sortChannels,
  TYPING_DISPLAY_MS,
  upsertChannel,
  type TypingMap,
} from "./chat";

/*
 * State of the team chat page (Phase 7): a pure reducer, so the order of
 * REST responses and live events can be unit-tested
 * (tests/client-chat.test.ts). The hook (hooks/useChat.ts) only feeds it.
 *
 * Only the open channel's messages are kept. A response or event for another
 * channel (the user switched while it was on the way) is ignored, except that
 * it still settles the user's own pending send.
 */

/** A message the user sent that the server has not confirmed yet. */
export interface PendingMessage {
  clientMessageId: string;
  channelId: string;
  body: string;
  createdAt: string;
  status: "sending" | "failed";
  error: string | null;
}

export type LoadStatus = "idle" | "loading" | "ready" | "error";

export interface ChatState {
  workspaceId: string | null;
  channels: ChatChannel[];
  channelsStatus: LoadStatus;
  channelsError: string | null;
  channelId: string | null;
  messages: ChatMessage[];
  messagesStatus: LoadStatus;
  messagesError: string | null;
  olderCursor: string | null;
  hasOlder: boolean;
  loadingOlder: boolean;
  pending: PendingMessage[];
  typing: TypingMap;
  online: string[];
  connection: ChatConnectionState;
  /** A lasting problem shown above the page (removed from the workspace, too many tabs). */
  notice: string | null;
  /** The last edit, delete, reaction or paging request that failed (dismissable). */
  actionError: string | null;
  /** Unread messages per channel id (never for the open channel). */
  unread: Record<string, number>;
  /** Of those, the ones that mention the user (PR 5). */
  mentions: Record<string, number>;
  /** "Ada mentioned you in #papers": the latest mention in another channel, until opened or dismissed. */
  mentionNotice: ChatMentionNotice | null;
}

export type ChatAction =
  | { type: "reset"; workspaceId: string | null }
  | { type: "channelsLoading" }
  | { type: "channelsLoaded"; channels: ChatChannel[]; wanted?: string | null }
  | { type: "channelsFailed"; error: string }
  | { type: "channelUpserted"; channel: ChatChannel }
  | { type: "channelSelected"; channelId: string }
  | { type: "olderRequested" }
  | {
      type: "pageLoaded";
      channelId: string;
      kind: "latest" | "older" | "after";
      messages: ChatMessage[];
      meta: ChatPageMeta;
    }
  | { type: "pageFailed"; channelId: string; kind: "latest" | "older" | "after"; error: string }
  | { type: "messageReceived"; message: ChatMessage }
  | { type: "reactionsUpdated"; update: ChatReactionUpdate }
  | { type: "pendingAdded"; pending: Omit<PendingMessage, "status" | "error"> }
  | { type: "pendingFailed"; clientMessageId: string; error: string }
  | { type: "pendingRetried"; clientMessageId: string }
  | { type: "pendingDiscarded"; clientMessageId: string }
  | { type: "typingReceived"; channelId: string; userId: string; at: number }
  | { type: "typingExpired"; now: number }
  | { type: "presenceSnapshot"; online: string[] }
  | { type: "presenceChanged"; userId: string; online: boolean }
  | { type: "connectionChanged"; connection: ChatConnectionState }
  | { type: "noticeSet"; notice: string | null }
  | { type: "actionErrorSet"; error: string | null }
  | { type: "activityReceived"; activity: ChatActivity; selfId: string | null }
  | { type: "channelRead"; channelId: string }
  | { type: "channelRemoved"; channelId: string; workspaceId: string }
  | { type: "mentionReceived"; notice: ChatMentionNotice }
  | { type: "mentionNoticeDismissed" };

export const initialChatState = (workspaceId: string | null): ChatState => ({
  workspaceId,
  channels: [],
  channelsStatus: "idle",
  channelsError: null,
  channelId: null,
  messages: [],
  messagesStatus: "idle",
  messagesError: null,
  olderCursor: null,
  hasOlder: false,
  loadingOlder: false,
  pending: [],
  typing: {},
  online: [],
  connection: "connecting",
  notice: null,
  actionError: null,
  unread: {},
  mentions: {},
  mentionNotice: null,
});

/** Switch to a channel: its messages are loaded next. */
const openChannel = (state: ChatState, channelId: string | null): ChatState =>
  channelId === state.channelId && state.messagesStatus !== "idle"
    ? state
    : {
        ...state,
        unread: channelId ? withCount(state.unread, channelId, 0) : state.unread,
        mentions: channelId ? withCount(state.mentions, channelId, 0) : state.mentions,
        mentionNotice: state.mentionNotice?.channelId === channelId ? null : state.mentionNotice,
        channelId,
        messages: [],
        messagesStatus: channelId ? "loading" : "idle",
        messagesError: null,
        olderCursor: null,
        hasOlder: false,
        loadingOlder: false,
        typing: {},
      };

export const chatReducer = (state: ChatState, action: ChatAction): ChatState => {
  switch (action.type) {
    case "reset":
      return { ...initialChatState(action.workspaceId), connection: state.connection };

    case "channelsLoading":
      return { ...state, channelsStatus: "loading", channelsError: null };

    case "channelsLoaded": {
      const channels = sortChannels(action.channels);
      const unread: Record<string, number> = {};
      const mentions: Record<string, number> = {};
      for (const c of channels) {
        if (c._id === state.channelId) continue;
        if (c.unreadCount) unread[c._id] = c.unreadCount;
        if (c.mentionCount) mentions[c._id] = c.mentionCount;
      }
      const next = { ...state, channels, unread, mentions, channelsStatus: "ready" as const, channelsError: null };
      // Keep the open channel if it still exists; otherwise open the wanted one, #general or the first.
      const keep = state.channelId && channels.some((c) => c._id === state.channelId);
      return keep ? next : openChannel(next, pickChannel(channels, action.wanted)?._id ?? null);
    }

    case "channelsFailed":
      return { ...state, channelsStatus: "error", channelsError: action.error };

    case "channelUpserted":
      if (action.channel.workspaceId !== state.workspaceId) return state;
      return { ...state, channels: upsertChannel(state.channels, action.channel) };

    case "channelSelected":
      if (!state.channels.some((c) => c._id === action.channelId)) return state;
      return openChannel(state, action.channelId);

    case "olderRequested":
      return state.hasOlder && !state.loadingOlder ? { ...state, loadingOlder: true } : state;

    case "pageLoaded": {
      if (action.channelId !== state.channelId) return state;
      const messages = mergeMessages(state.messages, action.messages);
      const settled = settlePending(state.pending, action.messages);
      if (action.kind === "latest") {
        return {
          ...state,
          messages,
          pending: settled,
          messagesStatus: "ready",
          messagesError: null,
          olderCursor: action.meta.nextCursor,
          hasOlder: action.meta.hasMore,
        };
      }
      if (action.kind === "older") {
        return {
          ...state,
          messages,
          pending: settled,
          olderCursor: action.meta.nextCursor,
          hasOlder: action.meta.hasMore,
          loadingOlder: false,
        };
      }
      return { ...state, messages, pending: settled };
    }

    case "pageFailed":
      if (action.channelId !== state.channelId) return state;
      if (action.kind === "latest") return { ...state, messagesStatus: "error", messagesError: action.error };
      if (action.kind === "older") return { ...state, loadingOlder: false };
      return state; // a failed catch-up is retried on the next reconnect

    case "messageReceived": {
      const pending = settlePending(state.pending, [action.message]);
      if (action.message.channelId !== state.channelId) return pending === state.pending ? state : { ...state, pending };
      return {
        ...state,
        pending,
        messages: mergeMessages(state.messages, [action.message]),
        // Whoever just posted has stopped typing.
        typing: removeTyper(state.typing, action.message.authorId),
      };
    }

    case "reactionsUpdated":
      if (action.update.channelId !== state.channelId) return state;
      return { ...state, messages: applyReactions(state.messages, action.update) };

    case "pendingAdded":
      return { ...state, pending: [...state.pending, { ...action.pending, status: "sending", error: null }] };

    case "pendingFailed":
      return {
        ...state,
        pending: state.pending.map((p) =>
          p.clientMessageId === action.clientMessageId ? { ...p, status: "failed", error: action.error } : p
        ),
      };

    case "pendingRetried":
      return {
        ...state,
        pending: state.pending.map((p) =>
          p.clientMessageId === action.clientMessageId ? { ...p, status: "sending", error: null } : p
        ),
      };

    case "pendingDiscarded":
      return { ...state, pending: state.pending.filter((p) => p.clientMessageId !== action.clientMessageId) };

    case "typingReceived":
      if (action.channelId !== state.channelId) return state;
      return { ...state, typing: addTyper(state.typing, action.userId, action.at) };

    case "typingExpired": {
      const typing = Object.fromEntries(
        Object.entries(state.typing).filter(([, at]) => action.now - at < TYPING_DISPLAY_MS)
      );
      return Object.keys(typing).length === Object.keys(state.typing).length ? state : { ...state, typing };
    }

    case "presenceSnapshot":
      return { ...state, online: [...new Set(action.online)] };

    case "presenceChanged":
      return { ...state, online: applyPresence(state.online, action.userId, action.online) };

    case "connectionChanged":
      return state.connection === action.connection ? state : { ...state, connection: action.connection };

    case "noticeSet":
      return { ...state, notice: action.notice };

    case "actionErrorSet":
      return state.actionError === action.error ? state : { ...state, actionError: action.error };

    case "activityReceived": {
      const { activity } = action;
      // The open channel is read as it arrives; your own messages are never unread.
      if (activity.workspaceId !== state.workspaceId || activity.channelId === state.channelId) return state;
      if (activity.authorId === action.selfId) return state;
      const mentioned = Boolean(action.selfId && activity.mentionIds?.includes(action.selfId));
      return {
        ...state,
        unread: withCount(state.unread, activity.channelId, (state.unread[activity.channelId] ?? 0) + 1),
        mentions: mentioned
          ? withCount(state.mentions, activity.channelId, (state.mentions[activity.channelId] ?? 0) + 1)
          : state.mentions,
      };
    }

    case "channelRead":
      return state.unread[action.channelId] || state.mentions[action.channelId]
        ? {
            ...state,
            unread: withCount(state.unread, action.channelId, 0),
            mentions: withCount(state.mentions, action.channelId, 0),
          }
        : state;

    case "mentionReceived": {
      const { notice } = action;
      // Already reading that channel, or about another workspace: nothing to say.
      if (notice.workspaceId !== state.workspaceId || notice.channelId === state.channelId) return state;
      return { ...state, mentionNotice: notice };
    }

    case "mentionNoticeDismissed":
      return state.mentionNotice ? { ...state, mentionNotice: null } : state;

    case "channelRemoved": {
      if (action.workspaceId !== state.workspaceId) return state;
      const channels = state.channels.filter((c) => c._id !== action.channelId);
      const next = {
        ...state,
        channels,
        unread: withCount(state.unread, action.channelId, 0),
        mentions: withCount(state.mentions, action.channelId, 0),
        mentionNotice: state.mentionNotice?.channelId === action.channelId ? null : state.mentionNotice,
      };
      if (state.channelId !== action.channelId) return next;
      // The open group is gone: go back to #general and say why.
      return {
        ...openChannel({ ...next, channelId: null }, pickChannel(channels, null)?._id ?? null),
        actionError: "You are no longer in that group.",
      };
    }
  }
};

/** A copy of the unread map with one count set (0 removes it). */
const withCount = (unread: Record<string, number>, channelId: string, count: number): Record<string, number> => {
  if ((unread[channelId] ?? 0) === count) return unread;
  const next = { ...unread };
  if (count > 0) next[channelId] = count;
  else delete next[channelId];
  return next;
};

/** Drop pending sends the server has confirmed (same clientMessageId). */
const settlePending = (pending: PendingMessage[], confirmed: readonly ChatMessage[]): PendingMessage[] => {
  if (pending.length === 0) return pending;
  const ids = new Set(confirmed.map((m) => m.clientMessageId));
  const next = pending.filter((p) => !ids.has(p.clientMessageId));
  return next.length === pending.length ? pending : next;
};

/** The open channel, or null. */
export const currentChannel = (state: ChatState): ChatChannel | null =>
  state.channels.find((c) => c._id === state.channelId) ?? null;

/** The newest confirmed message of the open channel: catching up starts after it. */
export const newestMessage = (state: ChatState): ChatMessage | null => state.messages.at(-1) ?? null;
