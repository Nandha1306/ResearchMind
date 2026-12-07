import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import * as chatApi from "../api/chat.api";
import { API_URL, ensureFreshToken } from "../api/axios";
import { openChatSocket, type ChatSocket } from "../lib/chat-socket";
import { messageBodyError } from "../lib/validations/chat.schema";
import { useAuthStore } from "../store/auth.store";
import { useWorkspaceStore } from "../store/workspace.store";
import type { ChatActivity, ChatChannel, ChatMentionNotice, ChatMessage, ChatReactionUpdate } from "../types/chat.types";
import {
  activeTypers,
  chatErrorMessage,
  chatSocketUrl,
  messageCursor,
  newClientMessageId,
  TYPING_SEND_INTERVAL_MS,
} from "../utils/chat";
import { chatReducer, currentChannel, initialChatState, newestMessage, type ChatState } from "../utils/chat-state";

/** Catch-up pages read after a reconnect before giving up (100 messages each). */
const MAX_CATCH_UP_PAGES = 10;

/** New messages in the open channel are marked read after this pause (one request for a burst). */
const MARK_READ_DELAY_MS = 800;

/**
 * Team chat (Phase 7, PR 3): channels, the open channel's messages, sending
 * with safe retries, edits, deletes, reactions, typing and presence. Writes go
 * through REST (api/chat.api.ts); the socket (lib/chat-socket.ts) only brings
 * other people's changes. The state rules live in utils/chat-state.ts.
 */
export const useChat = (workspaceId: string | undefined) => {
  const selfId = useAuthStore((s) => s.user?.id ?? null);
  const [state, dispatch] = useReducer(chatReducer, workspaceId ?? null, initialChatState);
  const [now, setNow] = useState(() => Date.now());

  // Read by socket handlers and async callbacks, which outlive a render.
  const stateRef = useRef<ChatState>(state);
  const socketRef = useRef<ChatSocket | null>(null);
  const lastTypingSentRef = useRef(0);
  const markReadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markReadPendingRef = useRef<{ channelId: string; mark: () => void } | null>(null);
  useEffect(() => {
    stateRef.current = state;
  });

  /** Tell the server the open channel is read (shortly, once for a burst of messages). */
  const markReadSoon = useCallback(
    (channelId: string) => {
      if (!workspaceId) return;
      if (markReadTimerRef.current) clearTimeout(markReadTimerRef.current);
      // Another channel's pending mark (the user switched channels) goes now.
      const previous = markReadPendingRef.current;
      if (previous && previous.channelId !== channelId) previous.mark();
      // A failed mark only leaves a badge for the next visit: not worth an error.
      const mark = () => void chatApi.markChannelRead(workspaceId, channelId).catch(() => undefined);
      markReadPendingRef.current = { channelId, mark };
      markReadTimerRef.current = setTimeout(() => {
        markReadTimerRef.current = null;
        markReadPendingRef.current = null;
        mark();
      }, MARK_READ_DELAY_MS);
    },
    [workspaceId]
  );
  // Leaving the page (or the workspace) sends a pending mark at once, so the
  // sidebar badge does not count messages the user has already seen.
  useEffect(
    () => () => {
      if (markReadTimerRef.current) clearTimeout(markReadTimerRef.current);
      markReadTimerRef.current = null;
      markReadPendingRef.current?.mark();
      markReadPendingRef.current = null;
    },
    [workspaceId]
  );

  /** Messages newer than the newest one held, plus a fresh latest page (edits and deletes made meanwhile). */
  const catchUp = useCallback(async (channelId: string) => {
    if (!workspaceId) return;
    try {
      const latest = await chatApi.fetchMessages(workspaceId, channelId);
      dispatch({ type: "pageLoaded", channelId, kind: "after", messages: latest.data, meta: latest.meta });
      for (let page = 0; page < MAX_CATCH_UP_PAGES; page++) {
        const newest = newestMessage(stateRef.current);
        if (!newest || stateRef.current.channelId !== channelId) return;
        const next = await chatApi.fetchMessages(workspaceId, channelId, { after: messageCursor(newest), limit: 100 });
        dispatch({ type: "pageLoaded", channelId, kind: "after", messages: next.data, meta: next.meta });
        if (!next.meta.hasMore) return;
      }
    } catch (error) {
      dispatch({ type: "pageFailed", channelId, kind: "after", error: chatErrorMessage(error) });
    }
  }, [workspaceId]);

  const joinChannel = useCallback(async (channelId: string) => {
    const chat = socketRef.current;
    if (!chat?.socket.connected) return;
    const ack = await chat.request("channel:join", { channelId });
    if (!ack.ok && ack.status === 403) dispatch({ type: "noticeSet", notice: "You no longer have access to this channel." });
  }, []);

  // A different workspace: start over and load its channels.
  useEffect(() => {
    dispatch({ type: "reset", workspaceId: workspaceId ?? null });
    if (!workspaceId) return;
    let cancelled = false;
    dispatch({ type: "channelsLoading" });
    chatApi
      .fetchChannels(workspaceId)
      .then((channels) => !cancelled && dispatch({ type: "channelsLoaded", channels }))
      .catch((error) => !cancelled && dispatch({ type: "channelsFailed", error: chatErrorMessage(error, "Could not load the channels.") }));
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  // The live connection, one per workspace.
  useEffect(() => {
    if (!workspaceId) return;
    const chat = openChatSocket({
      url: chatSocketUrl(API_URL, window.location.origin),
      getToken: () => useAuthStore.getState().accessToken,
      renewToken: (rejected) => ensureFreshToken(true, rejected),
      onConnectionChange: (connection) => dispatch({ type: "connectionChanged", connection }),
      onFatal: (notice) => dispatch({ type: "noticeSet", notice }),
      onConnected: (reconnected) => {
        void (async () => {
          const joined = await chat.request<{ online: string[] }>("workspace:join", { workspaceId });
          if (!joined.ok) {
            if (joined.status === 403) dispatch({ type: "noticeSet", notice: "You are no longer a member of this workspace." });
            return;
          }
          dispatch({ type: "presenceSnapshot", online: joined.data?.online ?? [] });
          const channelId = stateRef.current.channelId;
          if (!channelId) return;
          await joinChannel(channelId);
          // Rooms were lost with the connection: fetch what arrived meanwhile.
          if (reconnected && stateRef.current.messagesStatus === "ready") await catchUp(channelId);
        })();
      },
    });
    socketRef.current = chat;
    const { socket } = chat;

    const onMessage = ({ message }: { message: ChatMessage }) => dispatch({ type: "messageReceived", message });
    socket.on("message:new", onMessage);
    socket.on("message:updated", onMessage);
    socket.on("message:deleted", onMessage);
    socket.on("reaction:updated", (update: ChatReactionUpdate) => dispatch({ type: "reactionsUpdated", update }));
    socket.on("channel:created", ({ channel }: { channel: ChatChannel }) => dispatch({ type: "channelUpserted", channel }));
    socket.on("channel:updated", ({ channel }: { channel: ChatChannel }) => dispatch({ type: "channelUpserted", channel }));
    socket.on("typing", ({ channelId, userId }: { channelId: string; userId: string }) =>
      dispatch({ type: "typingReceived", channelId, userId, at: Date.now() })
    );
    socket.on("presence", ({ workspaceId: ws, userId, online }: { workspaceId: string; userId: string; online: boolean }) => {
      if (ws === workspaceId) dispatch({ type: "presenceChanged", userId, online });
    });
    socket.on("workspace:removed", ({ workspaceId: ws }: { workspaceId: string }) => {
      if (ws !== workspaceId) return;
      dispatch({ type: "noticeSet", notice: "You were removed from this workspace." });
      void useWorkspaceStore.getState().fetchWorkspaces();
    });
    // Unread badges: a message elsewhere counts; one in the open channel is read at once.
    socket.on("channel:activity", (activity: ChatActivity) => {
      const selfId = useAuthStore.getState().user?.id ?? null;
      if (activity.channelId === stateRef.current.channelId && activity.workspaceId === workspaceId) {
        if (activity.authorId !== selfId) markReadSoon(activity.channelId);
        return;
      }
      dispatch({ type: "activityReceived", activity, selfId });
    });
    socket.on("channel:read", ({ channelId }: { channelId: string }) => dispatch({ type: "channelRead", channelId }));
    socket.on("mention:new", (notice: ChatMentionNotice) => dispatch({ type: "mentionReceived", notice }));
    socket.on("channel:removed", ({ workspaceId: ws, channelId }: { workspaceId: string; channelId: string }) =>
      dispatch({ type: "channelRemoved", workspaceId: ws, channelId })
    );

    return () => {
      chat.close();
      if (socketRef.current === chat) socketRef.current = null;
    };
  }, [workspaceId, joinChannel, catchUp, markReadSoon]);

  // The open channel: join its room first, then load the newest page (nothing slips between the two).
  const channelId = state.channelId;
  useEffect(() => {
    if (!workspaceId || !channelId) return;
    let cancelled = false;
    void (async () => {
      await joinChannel(channelId);
      try {
        const page = await chatApi.fetchMessages(workspaceId, channelId);
        if (cancelled) return;
        dispatch({ type: "pageLoaded", channelId, kind: "latest", messages: page.data, meta: page.meta });
        markReadSoon(channelId);
      } catch (error) {
        if (!cancelled)
          dispatch({ type: "pageFailed", channelId, kind: "latest", error: chatErrorMessage(error, "Could not load the messages.") });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, channelId, joinChannel, markReadSoon]);

  // Expire typing indicators while someone is shown typing.
  const someoneTyping = Object.keys(state.typing).length > 0;
  useEffect(() => {
    if (!someoneTyping) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      dispatch({ type: "typingExpired", now: at });
    }, 1000);
    return () => clearInterval(timer);
  }, [someoneTyping]);

  const selectChannel = useCallback((id: string) => dispatch({ type: "channelSelected", channelId: id }), []);

  const reloadChannels = useCallback(async () => {
    if (!workspaceId) return;
    dispatch({ type: "channelsLoading" });
    try {
      dispatch({ type: "channelsLoaded", channels: await chatApi.fetchChannels(workspaceId) });
    } catch (error) {
      dispatch({ type: "channelsFailed", error: chatErrorMessage(error, "Could not load the channels.") });
    }
  }, [workspaceId]);

  const reloadMessages = useCallback(async () => {
    const id = stateRef.current.channelId;
    if (!workspaceId || !id) return;
    dispatch({ type: "channelSelected", channelId: id });
    try {
      const page = await chatApi.fetchMessages(workspaceId, id);
      dispatch({ type: "pageLoaded", channelId: id, kind: "latest", messages: page.data, meta: page.meta });
    } catch (error) {
      dispatch({ type: "pageFailed", channelId: id, kind: "latest", error: chatErrorMessage(error, "Could not load the messages.") });
    }
  }, [workspaceId]);

  const loadOlder = useCallback(async () => {
    const { channelId: id, olderCursor, hasOlder, loadingOlder } = stateRef.current;
    if (!workspaceId || !id || !hasOlder || !olderCursor || loadingOlder) return;
    dispatch({ type: "olderRequested" });
    try {
      const page = await chatApi.fetchMessages(workspaceId, id, { cursor: olderCursor });
      dispatch({ type: "pageLoaded", channelId: id, kind: "older", messages: page.data, meta: page.meta });
    } catch (error) {
      dispatch({ type: "pageFailed", channelId: id, kind: "older", error: chatErrorMessage(error) });
      dispatch({ type: "actionErrorSet", error: chatErrorMessage(error, "Could not load older messages.") });
    }
  }, [workspaceId]);

  const deliver = useCallback(
    async (channelId: string, body: string, clientMessageId: string) => {
      if (!workspaceId) return;
      try {
        const message = await chatApi.sendMessage(workspaceId, channelId, { body, clientMessageId });
        dispatch({ type: "messageReceived", message });
      } catch (error) {
        dispatch({ type: "pendingFailed", clientMessageId, error: chatErrorMessage(error, "Not sent.") });
      }
    },
    [workspaceId]
  );

  /** Send a message; returns a validation message instead when it cannot be sent. */
  const send = useCallback(
    (text: string): string | null => {
      const invalid = messageBodyError(text);
      if (invalid) return invalid;
      const channel = currentChannel(stateRef.current);
      if (!channel) return "Choose a channel first.";
      if (channel.archivedAt) return "This channel is archived.";
      const clientMessageId = newClientMessageId();
      const body = text.trim();
      dispatch({
        type: "pendingAdded",
        pending: { clientMessageId, channelId: channel._id, body, createdAt: new Date().toISOString() },
      });
      lastTypingSentRef.current = 0;
      void deliver(channel._id, body, clientMessageId);
      return null;
    },
    [deliver]
  );

  /** Send a failed message again with the same id: the server never posts it twice. */
  const retry = useCallback(
    (clientMessageId: string) => {
      const pending = stateRef.current.pending.find((p) => p.clientMessageId === clientMessageId);
      if (!pending) return;
      dispatch({ type: "pendingRetried", clientMessageId });
      void deliver(pending.channelId, pending.body, clientMessageId);
    },
    [deliver]
  );

  const discard = useCallback((clientMessageId: string) => dispatch({ type: "pendingDiscarded", clientMessageId }), []);

  /** Runs a write; its result arrives live as well, merging twice is harmless. */
  const write = useCallback(async (fn: () => Promise<void>, fallback: string): Promise<boolean> => {
    dispatch({ type: "actionErrorSet", error: null });
    try {
      await fn();
      return true;
    } catch (error) {
      dispatch({ type: "actionErrorSet", error: chatErrorMessage(error, fallback) });
      return false;
    }
  }, []);

  const edit = useCallback(
    (messageId: string, text: string): Promise<boolean> => {
      const invalid = messageBodyError(text);
      if (invalid) {
        dispatch({ type: "actionErrorSet", error: invalid });
        return Promise.resolve(false);
      }
      return write(async () => {
        const message = await chatApi.editMessage(workspaceId as string, messageId, text.trim());
        dispatch({ type: "messageReceived", message });
      }, "Could not edit the message.");
    },
    [workspaceId, write]
  );

  const remove = useCallback(
    (message: ChatMessage): Promise<boolean> =>
      write(async () => {
        await chatApi.deleteMessage(workspaceId as string, message._id);
        const at = new Date().toISOString();
        dispatch({ type: "messageReceived", message: { ...message, body: "", reactions: [], deletedAt: at, updatedAt: at } });
      }, "Could not delete the message."),
    [workspaceId, write]
  );

  const react = useCallback(
    (message: ChatMessage, emoji: string): Promise<boolean> =>
      write(async () => {
        const result = await chatApi.toggleReaction(workspaceId as string, message._id, emoji);
        dispatch({ type: "reactionsUpdated", update: { _id: result._id, channelId: message.channelId, reactions: result.reactions } });
      }, "Could not update the reaction."),
    [workspaceId, write]
  );

  /** Create a channel (public, or private with picked members) and open it. Throws the user-facing message on failure. */
  const createChannel = useCallback(
    async (input: { name: string; description?: string; type?: "public" | "private"; memberIds?: string[] }): Promise<void> => {
      if (!workspaceId) throw new Error("Please select a workspace.");
      try {
        const channel = await chatApi.createChannel(workspaceId, input);
        dispatch({ type: "channelUpserted", channel });
        dispatch({ type: "channelSelected", channelId: channel._id });
      } catch (error) {
        throw new Error(chatErrorMessage(error, "Could not create the channel."), { cause: error });
      }
    },
    [workspaceId]
  );

  /** Rename, describe, archive or restore a channel. Throws the user-facing message on failure. */
  const updateChannel = useCallback(
    async (id: string, input: { name?: string; description?: string; archived?: boolean }): Promise<void> => {
      if (!workspaceId) return;
      try {
        dispatch({ type: "channelUpserted", channel: await chatApi.updateChannel(workspaceId, id, input) });
      } catch (error) {
        throw new Error(chatErrorMessage(error, "Could not update the channel."), { cause: error });
      }
    },
    [workspaceId]
  );

  /** Open the direct conversation with a member (created on first use). Throws the user-facing message on failure. */
  const openDirectMessage = useCallback(
    async (userId: string): Promise<void> => {
      if (!workspaceId) throw new Error("Please select a workspace.");
      try {
        const channel = await chatApi.openDirectMessage(workspaceId, userId);
        dispatch({ type: "channelUpserted", channel });
        dispatch({ type: "channelSelected", channelId: channel._id });
      } catch (error) {
        throw new Error(chatErrorMessage(error, "Could not open the conversation."), { cause: error });
      }
    },
    [workspaceId]
  );

  /** Add people to a private group. Throws the user-facing message on failure. */
  const addMembers = useCallback(
    async (channelId: string, userIds: string[]): Promise<void> => {
      if (!workspaceId) return;
      try {
        dispatch({ type: "channelUpserted", channel: await chatApi.addChannelMembers(workspaceId, channelId, userIds) });
      } catch (error) {
        throw new Error(chatErrorMessage(error, "Could not add them."), { cause: error });
      }
    },
    [workspaceId]
  );

  /** Remove someone from a private group, or leave it (your own id). Throws the user-facing message on failure. */
  const removeMember = useCallback(
    async (channelId: string, userId: string): Promise<void> => {
      if (!workspaceId) return;
      try {
        const channel = await chatApi.removeChannelMember(workspaceId, channelId, userId);
        if (userId === useAuthStore.getState().user?.id) {
          dispatch({ type: "channelRemoved", workspaceId, channelId });
          dispatch({ type: "actionErrorSet", error: null });
        } else {
          dispatch({ type: "channelUpserted", channel });
        }
      } catch (error) {
        throw new Error(chatErrorMessage(error, "Could not update the group."), { cause: error });
      }
    },
    [workspaceId]
  );

  /** Tell the others the user is typing (at most once per 2 s). */
  const notifyTyping = useCallback(() => {
    const chat = socketRef.current;
    const id = stateRef.current.channelId;
    if (!chat?.socket.connected || !id) return;
    const at = Date.now();
    if (at - lastTypingSentRef.current < TYPING_SEND_INTERVAL_MS) return;
    lastTypingSentRef.current = at;
    chat.socket.emit("typing", { channelId: id });
  }, []);

  const channel = currentChannel(state);
  return {
    state,
    channel,
    selfId,
    pending: state.pending.filter((p) => p.channelId === state.channelId),
    typingUserIds: activeTypers(state.typing, now, selfId),
    actionError: state.actionError,
    clearActionError: () => dispatch({ type: "actionErrorSet", error: null }),
    dismissMentionNotice: () => dispatch({ type: "mentionNoticeDismissed" }),
    selectChannel,
    reloadChannels,
    reloadMessages,
    loadOlder,
    send,
    retry,
    discard,
    edit,
    remove,
    react,
    createChannel,
    updateChannel,
    openDirectMessage,
    addMembers,
    removeMember,
    notifyTyping,
  };
};
