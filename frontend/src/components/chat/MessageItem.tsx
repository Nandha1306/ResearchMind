import React, { useState } from "react";
import { AlertCircle, Loader2, Pencil, RotateCcw, SmilePlus, Trash2, X } from "lucide-react";
import { MathMarkdown } from "../ui/MathMarkdown";
import type { ChatMessage } from "../../types/chat.types";
import type { PendingMessage } from "../../utils/chat-state";
import { chatMarkdown, hasReacted, QUICK_REACTIONS } from "../../utils/chat";
import { MAX_MESSAGE_LENGTH } from "../../lib/validations/chat.schema";

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

const Avatar: React.FC<{ name: string }> = ({ name }) => (
  <div
    className="w-8 h-8 rounded-lg bg-accent-bg text-accent-primary text-[12px] font-bold flex items-center justify-center shrink-0 select-none"
    aria-hidden="true"
  >
    {name.trim().charAt(0).toUpperCase() || "?"}
  </div>
);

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
  onEdit,
  onDelete,
  onReact,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.body);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const startEdit = () => {
    setDraft(message.body);
    setEditing(true);
  };

  const saveEdit = async () => {
    if (draft.trim() === message.body) {
      setEditing(false);
      return;
    }
    setBusy(true);
    const ok = await onEdit(message._id, draft);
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

  return (
    <div className={`group relative flex gap-3 px-4 hover:bg-bg-elevated/40 ${showHeader ? "pt-3 pb-1" : "py-0.5"}`}>
      <div className="w-8 shrink-0">
        {showHeader ? (
          <Avatar name={authorName} />
        ) : (
          <span className="hidden group-hover:flex justify-end whitespace-nowrap text-[10px] text-text-muted pt-1">
            {timeOf(message.createdAt)}
          </span>
        )}
      </div>

      <div className="flex-1 min-w-0">
        {showHeader && (
          <div className="flex items-baseline gap-2">
            <span className="text-[13px] font-bold text-text-primary">{authorName}</span>
            <time dateTime={message.createdAt} className="text-[11px] text-text-muted">
              {timeOf(message.createdAt)}
            </time>
          </div>
        )}

        {deleted ? (
          <p className="text-[13px] italic text-text-muted">This message was deleted.</p>
        ) : editing ? (
          <div className="space-y-2 py-1">
            <textarea
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void saveEdit();
                }
                if (event.key === "Escape") setEditing(false);
              }}
              maxLength={MAX_MESSAGE_LENGTH}
              rows={Math.min(8, Math.max(2, draft.split("\n").length))}
              className="w-full resize-none rounded-lg border border-accent-primary/50 bg-bg-base px-3 py-2 text-[13px] text-text-primary outline-none"
            />
            <div className="flex items-center gap-2 text-[11px] text-text-muted">
              <button
                type="button"
                onClick={() => void saveEdit()}
                disabled={busy}
                className="h-7 px-3 rounded-md bg-accent-primary text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {busy && <Loader2 className="w-3 h-3 animate-spin" />} Save
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="h-7 px-3 rounded-md border border-border-default text-text-secondary font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <span>Enter to save · Esc to cancel</span>
            </div>
          </div>
        ) : (
          <div className="text-[13px] leading-relaxed text-text-primary break-words chat-markdown">
            <MathMarkdown content={chatMarkdown(message.body)} math={false} />
            {message.editedAt && <span className="text-[10px] text-text-muted"> (edited)</span>}
          </div>
        )}

        {!deleted && message.reactions.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-1">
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
                  className={`h-6 px-1.5 rounded-full border text-[12px] inline-flex items-center gap-1 cursor-pointer disabled:cursor-default ${
                    mine
                      ? "border-accent-primary/50 bg-accent-bg text-accent-primary"
                      : "border-border-subtle bg-bg-elevated text-text-secondary hover:border-border-default"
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
          <div className="flex items-center gap-2 py-1 text-[12px]">
            <span className="text-text-secondary">Delete this message?</span>
            <button
              type="button"
              onClick={() => void confirmDelete()}
              disabled={busy}
              className="h-7 px-3 rounded-md bg-error/15 text-error font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {busy && <Loader2 className="w-3 h-3 animate-spin" />} Delete
            </button>
            <button
              type="button"
              onClick={() => setConfirmingDelete(false)}
              className="h-7 px-3 rounded-md border border-border-default text-text-secondary font-semibold cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {actions && (
        <div className="absolute right-4 -top-3 hidden group-hover:flex group-focus-within:flex items-center gap-0.5 rounded-lg border border-border-default bg-bg-surface shadow-lg p-0.5">
          {canReact && (
            <button
              type="button"
              onClick={() => setPicking((v) => !v)}
              className="p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-elevated cursor-pointer"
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
              className="p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-elevated cursor-pointer"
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
              className="p-1.5 rounded-md text-text-muted hover:text-error hover:bg-error/10 cursor-pointer"
              aria-label="Delete message"
              title="Delete"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          {picking && (
            <div className="absolute right-0 top-8 z-10 flex gap-0.5 rounded-lg border border-border-default bg-bg-surface shadow-lg p-1">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => react(emoji)}
                  className="w-8 h-8 rounded-md hover:bg-bg-elevated text-[16px] cursor-pointer"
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
  onRetry: (clientMessageId: string) => void;
  onDiscard: (clientMessageId: string) => void;
}

/** A sent message the server has not confirmed yet, or that failed. */
export const PendingItem: React.FC<PendingItemProps> = ({ pending, authorName, onRetry, onDiscard }) => (
  <div className="flex gap-3 px-4 pt-3 pb-1 opacity-80">
    <Avatar name={authorName} />
    <div className="flex-1 min-w-0">
      <div className="flex items-baseline gap-2">
        <span className="text-[13px] font-bold text-text-primary">{authorName}</span>
        <span className="text-[11px] text-text-muted inline-flex items-center gap-1">
          {pending.status === "sending" ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin" /> Sending…
            </>
          ) : (
            <span className="text-error inline-flex items-center gap-1">
              <AlertCircle className="w-3 h-3" /> {pending.error ?? "Not sent."}
            </span>
          )}
        </span>
      </div>
      <p className="text-[13px] text-text-secondary whitespace-pre-wrap break-words">{pending.body}</p>
      {pending.status === "failed" && (
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={() => onRetry(pending.clientMessageId)}
            className="text-[12px] font-semibold text-accent-primary inline-flex items-center gap-1 hover:underline cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Retry
          </button>
          <button
            type="button"
            onClick={() => onDiscard(pending.clientMessageId)}
            className="text-[12px] font-semibold text-text-muted inline-flex items-center gap-1 hover:underline cursor-pointer"
          >
            <X className="w-3 h-3" /> Discard
          </button>
        </div>
      )}
    </div>
  </div>
);
