import React, { useMemo, useState } from "react";
import type { Options as MarkdownOptions } from "react-markdown";
import { AlertCircle, Bot, Loader2, Pencil, RotateCcw, SmilePlus, Trash2, X } from "lucide-react";
import { MathMarkdown } from "../ui/MathMarkdown";
import type { ChatMessage } from "../../types/chat.types";
import type { PendingMessage } from "../../utils/chat-state";
import { chatMarkdown, hasReacted, QUICK_REACTIONS } from "../../utils/chat";
import { MAX_MESSAGE_LENGTH } from "../../lib/validations/chat.schema";
import {
  decodeMentions,
  encodeMentions,
  mentionsAsText,
  remarkMentions,
  type MentionPerson,
} from "../../utils/chat-mentions";
import { MentionTextarea } from "./MentionTextarea";
import { ChatAvatar } from "./ChatAvatar";

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });


interface MessageItemProps {
  message: ChatMessage;
  authorName: string;
  /** Show the avatar, name and time (first message of a block). */
  showHeader: boolean;
  selfId: string | null;
  canEdit: boolean;
  canDelete: boolean;
  canReact: boolean;
  nameOf: (userId: string) => string;
  /** Who can be @mentioned when editing. */
  people: readonly MentionPerson[];
  onEdit: (messageId: string, body: string) => Promise<boolean>;
  onDelete: (message: ChatMessage) => Promise<boolean>;
  onReact: (message: ChatMessage, emoji: string) => Promise<boolean>;
}

/** One chat message: Markdown body (hardened, ARC-002), reactions, edit and delete (Phase 7). */
export const MessageItem: React.FC<MessageItemProps> = ({
  message,
  authorName,
  showHeader,
  selfId,
  canEdit,
  canDelete,
  canReact,
  nameOf,
  people,
  onEdit,
  onDelete,
  onReact,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.body);
  const [picked, setPicked] = useState<MentionPerson[]>([]);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const startEdit = () => {
    // Mentions are edited as "@Name"; they become tokens again on save.
    const decoded = decodeMentions(message.body, nameOf);
    setDraft(decoded.text);
    setPicked(decoded.picked);
    setEditing(true);
  };

  const saveEdit = async () => {
    const body = encodeMentions(draft, picked);
    if (body.trim() === message.body) {
      setEditing(false);
      return;
    }
    setBusy(true);
    const ok = await onEdit(message._id, body);
    setBusy(false);
    if (ok) setEditing(false);
  };

  const confirmDelete = async () => {
    setBusy(true);
    await onDelete(message);
    setBusy(false);
    setConfirmingDelete(false);
  };

  const react = (emoji: string) => {
    setPicking(false);
    void onReact(message, emoji);
  };

  const deleted = Boolean(message.deletedAt);
  const actions = !deleted && !editing && (canEdit || canDelete || canReact);
  const mentionsMe = Boolean(!deleted && selfId && message.mentionIds?.includes(selfId));
  const plugins = useMemo<MarkdownOptions["remarkPlugins"]>(() => [[remarkMentions, { nameOf, selfId }]], [nameOf, selfId]);

  return (
    <div
      className={`group relative flex gap-3 pl-[18px] pr-5 border-l-2 ${showHeader ? "pt-3 pb-1" : "py-0.5"} ${
        mentionsMe
          ? "border-hl-pink bg-hl-pink/[0.14] hover:bg-hl-pink/20"
          : "border-transparent hover:bg-text-primary/[0.03]"
      }`}
    >
      <div className="w-9 shrink-0">
        {showHeader ? (
          <ChatAvatar name={authorName} seed={message.authorId} size={36} />
        ) : (
          <span className="hidden group-hover:flex justify-end whitespace-nowrap text-[11px] text-text-muted pt-[3px] tabular-nums">
            {timeOf(message.createdAt)}
          </span>
        )}
      </div>

      <div className="flex-1 min-w-0">
        {showHeader && (
          <div className="flex items-baseline flex-wrap gap-x-2.5 gap-y-1">
            <span className="text-[14px] font-bold text-text-primary">{authorName}</span>
            {message.via === "agent" && (
              <span className="tag tag-plain self-center" title="Written by the AI agent and approved by the author">
                <Bot className="w-3 h-3" aria-hidden="true" /> via AI Agent
              </span>
            )}
            <time dateTime={message.createdAt} className="text-[12px] text-text-muted tabular-nums">
              {timeOf(message.createdAt)}
            </time>
          </div>
        )}

        {deleted ? (
          <p className="text-[14px] italic text-text-muted">This message was deleted.</p>
        ) : editing ? (
          <div className="space-y-2 py-1">
            <MentionTextarea
              autoFocus
              value={draft}
              onValueChange={setDraft}
              people={people}
              onPick={(person) => setPicked((list) => [...list, person])}
              aria-label="Edit message"
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void saveEdit();
                }
                if (event.key === "Escape") setEditing(false);
              }}
              maxLength={MAX_MESSAGE_LENGTH}
              rows={Math.min(8, Math.max(2, draft.split("\n").length))}
              className="input-paper block resize-none px-3 py-2 text-[14.5px] leading-normal"
            />
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-text-muted">
              <button type="button" onClick={() => void saveEdit()} disabled={busy} className="btn-ink btn-sm">
                {busy && <Loader2 className="w-3 h-3 animate-spin" />} Save
              </button>
              <button type="button" onClick={() => setEditing(false)} className="btn-quiet btn-sm">
                Cancel
              </button>
              <span>Enter to save · Esc to cancel</span>
            </div>
          </div>
        ) : (
          <div className="text-[15px] leading-normal text-text-primary break-words max-w-[72ch] chat-markdown">
            <MathMarkdown content={chatMarkdown(message.body)} math={false} extraRemarkPlugins={plugins} />
            {message.editedAt && <span className="text-[12px] text-text-muted"> (edited)</span>}
          </div>
        )}

        {!deleted && message.reactions.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1.5">
            {message.reactions.map((reaction) => {
              const mine = hasReacted(reaction, selfId);
              const who = reaction.userIds.map(nameOf).join(", ");
              return (
                <button
                  key={reaction.emoji}
                  type="button"
                  disabled={!canReact}
                  onClick={() => react(reaction.emoji)}
                  title={who}
                  aria-pressed={mine}
                  aria-label={`${reaction.emoji} ${reaction.userIds.length}: ${who}`}
                  className={`h-6 px-2 rounded-full border text-[13px] leading-none inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-default transition-colors ${
                    mine
                      ? "border-hl-yellow bg-hl-yellow/60 dark:bg-hl-yellow text-on-hl"
                      : "border-border-default bg-bg-surface text-text-secondary hover:border-border-strong"
                  }`}
                >
                  <span>{reaction.emoji}</span>
                  <span className="font-semibold">{reaction.userIds.length}</span>
                </button>
              );
            })}
          </div>
        )}

        {confirmingDelete && (
          <div className="flex flex-wrap items-center gap-2 py-1.5 text-[13px]">
            <span className="text-text-secondary">Delete this message?</span>
            <button type="button" onClick={() => void confirmDelete()} disabled={busy} className="btn-danger btn-sm">
              {busy && <Loader2 className="w-3 h-3 animate-spin" />} Delete
            </button>
            <button type="button" onClick={() => setConfirmingDelete(false)} className="btn-quiet btn-sm">
              Cancel
            </button>
          </div>
        )}
      </div>

      {actions && (
        <div className="absolute right-5 -top-3.5 hidden group-hover:flex group-focus-within:flex items-center gap-0.5 rounded-lg border border-border-default bg-bg-surface shadow-sheet p-0.5">
          {canReact && (
            <button
              type="button"
              onClick={() => setPicking((v) => !v)}
              className="w-7 h-7 grid place-items-center rounded-md text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] cursor-pointer"
              aria-label="Add reaction"
              aria-expanded={picking}
              title="Add reaction"
            >
              <SmilePlus className="w-3.5 h-3.5" />
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={startEdit}
              className="w-7 h-7 grid place-items-center rounded-md text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] cursor-pointer"
              aria-label="Edit message"
              title="Edit"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          )}
          {canDelete && (
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              className="w-7 h-7 grid place-items-center rounded-md text-text-secondary hover:text-error hover:bg-error/10 cursor-pointer"
              aria-label="Delete message"
              title="Delete"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          {picking && (
            <div className="absolute right-0 top-9 z-10 flex gap-0.5 rounded-lg border border-border-default bg-bg-surface shadow-sheet p-1">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => react(emoji)}
                  className="w-8 h-8 rounded-md hover:bg-text-primary/[0.06] text-[16px] cursor-pointer"
                  aria-label={`React with ${emoji}`}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface PendingItemProps {
  pending: PendingMessage;
  authorName: string;
  /** The user's id, for the avatar colour. */
  authorId?: string | null;
  nameOf: (userId: string) => string;
  onRetry: (clientMessageId: string) => void;
  onDiscard: (clientMessageId: string) => void;
}

/** A sent message the server has not confirmed yet, or that failed. */
export const PendingItem: React.FC<PendingItemProps> = ({ pending, authorName, authorId, nameOf, onRetry, onDiscard }) => (
  <div className={`flex gap-3 pl-[18px] pr-5 pt-3 pb-1 border-l-2 border-transparent ${pending.status === "sending" ? "opacity-70" : ""}`}>
    <ChatAvatar name={authorName} seed={authorId} size={36} />
    <div className="flex-1 min-w-0">
      <div className="flex items-baseline gap-2.5">
        <span className="text-[14px] font-bold text-text-primary">{authorName}</span>
        <span className="text-[12px] text-text-muted inline-flex items-center gap-1">
          {pending.status === "sending" ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> Sending…
            </>
          ) : (
            <span className="text-error inline-flex items-center gap-1">
              <AlertCircle className="w-3 h-3" aria-hidden="true" /> {pending.error ?? "Not sent."}
            </span>
          )}
        </span>
      </div>
      <p className="text-[15px] leading-normal text-text-secondary whitespace-pre-wrap break-words max-w-[72ch]">
        {mentionsAsText(pending.body, nameOf)}
      </p>
      {pending.status === "failed" && (
        <div className="flex gap-2 pt-1.5">
          <button type="button" onClick={() => onRetry(pending.clientMessageId)} className="btn-quiet btn-sm">
            <RotateCcw className="w-3 h-3" aria-hidden="true" /> Retry
          </button>
          <button
            type="button"
            onClick={() => onDiscard(pending.clientMessageId)}
            className="h-[30px] px-2 inline-flex items-center gap-1 text-[12px] font-semibold text-text-muted hover:text-text-primary cursor-pointer"
          >
            <X className="w-3 h-3" aria-hidden="true" /> Discard
          </button>
        </div>
      )}
    </div>
  </div>
);
