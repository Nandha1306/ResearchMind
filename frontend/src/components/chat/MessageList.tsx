import React, { useLayoutEffect, useRef } from "react";
import { Hash, Loader2, Lock, RotateCcw } from "lucide-react";
import type { ChatChannel, ChatMessage } from "../../types/chat.types";
import type { LoadStatus, PendingMessage } from "../../utils/chat-state";
import { canDeleteMessage, canEditMessage, channelTypeOf, dayKey, dayLabel, dmPartnerId, startsGroup } from "../../utils/chat";
import type { MentionPerson } from "../../utils/chat-mentions";
import { MessageItem, PendingItem } from "./MessageItem";
import { ChatAvatar } from "./ChatAvatar";

/** Within this distance of the bottom, new messages keep the view at the bottom. */
const STICK_TO_BOTTOM_PX = 120;

interface MessageListProps {
  channel: ChatChannel;
  /** "#general", "design-team" or the other person's name. */
  title: string;
  messages: ChatMessage[];
  pending: PendingMessage[];
  status: LoadStatus;
  error: string | null;
  hasOlder: boolean;
  loadingOlder: boolean;
  selfId: string | null;
  isOwner: boolean;
  nameOf: (userId: string) => string;
  /** Who can be @mentioned when editing. */
  people: readonly MentionPerson[];
  onLoadOlder: () => void;
  onRetryLoad: () => void;
  onEdit: (messageId: string, body: string) => Promise<boolean>;
  onDelete: (message: ChatMessage) => Promise<boolean>;
  onReact: (message: ChatMessage, emoji: string) => Promise<boolean>;
  onRetrySend: (clientMessageId: string) => void;
  onDiscard: (clientMessageId: string) => void;
}

/**
 * The open channel's messages, oldest at the top. Follows new messages while
 * the reader is at the bottom, and keeps the reading position when older
 * messages are loaded above.
 */
export const MessageList: React.FC<MessageListProps> = ({
  channel,
  title,
  messages,
  pending,
  status,
  error,
  hasOlder,
  loadingOlder,
  selfId,
  isOwner,
  nameOf,
  people,
  onLoadOlder,
  onRetryLoad,
  onEdit,
  onDelete,
  onReact,
  onRetrySend,
  onDiscard,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const previous = useRef<{ channelId: string; firstId: string | null; height: number }>({
    channelId: "",
    firstId: null,
    height: 0,
  });

  // After each render: keep the position when older messages were added at
  // the top, otherwise follow the bottom if the reader was there.
  const firstId = messages[0]?._id ?? null;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const before = previous.current;
    const sameChannel = before.channelId === channel._id;
    if (sameChannel && before.firstId && firstId !== before.firstId && !atBottomRef.current) {
      el.scrollTop += el.scrollHeight - before.height;
    } else if (!sameChannel || atBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
    previous.current = { channelId: channel._id, firstId, height: el.scrollHeight };
  });

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_TO_BOTTOM_PX;
    if (el.scrollTop < 80 && hasOlder && !loadingOlder) onLoadOlder();
  };

  const readOnly = Boolean(channel.archivedAt);
  const type = channelTypeOf(channel);

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      className="flex-1 min-h-0 overflow-y-auto pt-2 pb-4"
      role="log"
      aria-live="polite"
      aria-label={`Messages in ${title}`}
    >
      {status === "loading" && (
        <div className="h-full flex items-center justify-center gap-2 text-[13.5px] text-text-muted">
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Loading messages…
        </div>
      )}

      {status === "error" && (
        <div className="h-full flex flex-col items-center justify-center gap-3 text-center px-6">
          <p className="text-[13.5px] text-error">{error}</p>
          <button type="button" onClick={onRetryLoad} className="btn-quiet btn-sm">
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Try again
          </button>
        </div>
      )}

      {status === "ready" && (
        <>
          {hasOlder ? (
            <div className="flex justify-center py-2">
              <button
                type="button"
                onClick={onLoadOlder}
                disabled={loadingOlder}
                className="link-ink text-[13px] inline-flex items-center gap-1.5 disabled:opacity-60"
              >
                {loadingOlder && <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />} Load older messages
              </button>
            </div>
          ) : (
            <div className="px-5 pt-6 pb-3 space-y-2">
              {type === "dm" ? (
                <ChatAvatar name={title} seed={dmPartnerId(channel, selfId)} size={44} />
              ) : (
                <div
                  className="w-11 h-11 rounded-full border border-border-strong text-text-muted grid place-items-center"
                  aria-hidden="true"
                >
                  {type === "private" ? <Lock className="w-5 h-5" /> : <Hash className="w-5 h-5" />}
                </div>
              )}
              <h2 className="font-display text-[26px] leading-tight text-text-primary pt-1">
                {type === "dm" ? title : `Welcome to ${title}`}
              </h2>
              <p className="font-read text-[15px] leading-relaxed text-text-secondary max-w-[62ch]">
                {type === "dm"
                  ? `This is the start of your direct messages with ${title}. Only the two of you can see them.`
                  : type === "private"
                    ? channel.description || "A private group: only its members can see it."
                    : channel.description || "This is the start of the channel."}
              </p>
            </div>
          )}

          {messages.map((message, index) => {
            const before = messages[index - 1];
            const newDay = !before || dayKey(before.createdAt) !== dayKey(message.createdAt);
            return (
              <React.Fragment key={message._id}>
                {newDay && (
                  <div className="flex items-center gap-3 px-5 pt-5 pb-1" role="separator">
                    <div className="flex-1 h-px bg-border-default" />
                    <span className="text-[12px] font-semibold text-text-muted">{dayLabel(message.createdAt)}</span>
                    <div className="flex-1 h-px bg-border-default" />
                  </div>
                )}
                <MessageItem
                  message={message}
                  authorName={nameOf(message.authorId)}
                  showHeader={newDay || startsGroup(message, before)}
                  selfId={selfId}
                  canEdit={canEditMessage(message, selfId, channel)}
                  canDelete={canDeleteMessage(message, selfId, isOwner, channel)}
                  canReact={!readOnly}
                  nameOf={nameOf}
                  people={people}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  onReact={onReact}
                />
              </React.Fragment>
            );
          })}

          {pending.map((p) => (
            <PendingItem
              key={p.clientMessageId}
              pending={p}
              authorName={selfId ? nameOf(selfId) : "You"}
              authorId={selfId}
              nameOf={nameOf}
              onRetry={onRetrySend}
              onDiscard={onDiscard}
            />
          ))}
        </>
      )}
    </div>
  );
};
