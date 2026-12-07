import React, { useState } from "react";
import { Crown, Loader2, LogOut, UserMinus, UserPlus, X } from "lucide-react";
import type { ChatChannel } from "../../types/chat.types";
import type { WorkspaceMember } from "../../types/workspace.types";
import { MemberPicker } from "./MemberPicker";

const Shell: React.FC<{ title: string; busy: boolean; onClose: () => void; children: React.ReactNode }> = ({
  title,
  busy,
  onClose,
  children,
}) => (
  <div
    className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
    role="presentation"
    onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-bg-surface border border-border-default rounded-xl shadow-2xl p-5 space-y-4"
      onKeyDown={(event) => event.key === "Escape" && !busy && onClose()}
    >
      <div className="flex items-center justify-between">
        <h2 className="text-base font-bold text-text-primary">{title}</h2>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-elevated cursor-pointer"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      {children}
    </div>
  </div>
);

interface DirectMessageDialogProps {
  /** Workspace members other than the user. */
  people: WorkspaceMember[];
  online: string[];
  onOpen: (userId: string) => Promise<void>;
  onClose: () => void;
}

/** Pick a member to talk to privately (Phase 7, PR 4). */
export const DirectMessageDialog: React.FC<DirectMessageDialogProps> = ({ people, online, onOpen, onClose }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = async (userId: string) => {
    setBusy(true);
    setError(null);
    try {
      await onOpen(userId);
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Shell title="New direct message" busy={busy} onClose={onClose}>
      <p className="text-[12px] text-text-muted">Only the two of you can see the conversation.</p>
      <MemberPicker
        members={people}
        online={online}
        onPick={(userId) => void pick(userId)}
        emptyText="Nobody else is in this workspace yet. Invite someone with the workspace's invite code."
        disabled={busy}
      />
      {busy && (
        <p className="flex items-center gap-2 text-[12px] text-text-muted">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Opening…
        </p>
      )}
      {error && (
        <p role="alert" className="text-[12px] text-error">
          {error}
        </p>
      )}
    </Shell>
  );
};

interface GroupMembersDialogProps {
  channel: ChatChannel;
  /** Everyone in the workspace (names for the member list, and who can be added). */
  workspaceMembers: WorkspaceMember[];
  online: string[];
  selfId: string | null;
  nameOf: (userId: string) => string;
  onAdd: (userIds: string[]) => Promise<void>;
  onRemove: (userId: string) => Promise<void>;
  onClose: () => void;
}

/**
 * A private group's members (Phase 7, PR 4): anyone in the group adds people;
 * its admin removes them; anyone leaves.
 */
export const GroupMembersDialog: React.FC<GroupMembersDialogProps> = ({
  channel,
  workspaceMembers,
  online,
  selfId,
  nameOf,
  onAdd,
  onRemove,
  onClose,
}) => {
  const [adding, setAdding] = useState<string[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const memberIds = channel.memberIds ?? [];
  const isAdmin = channel.createdBy === selfId;
  const candidates = workspaceMembers.filter((m) => !memberIds.includes(m.userId));
  const archived = Boolean(channel.archivedAt);

  const run = async (fn: () => Promise<void>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      after?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title={`Members of ${channel.name}`} busy={busy} onClose={onClose}>
      <ul className="space-y-0.5" aria-label="Members">
        {memberIds.map((userId) => (
          <li key={userId} className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-bg-elevated">
            <span className="relative w-7 h-7 rounded-lg bg-accent-bg text-accent-primary text-[11px] font-bold flex items-center justify-center shrink-0">
              {nameOf(userId).charAt(0).toUpperCase()}
              {online.includes(userId) && (
                <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-success border-2 border-bg-surface" />
              )}
            </span>
            <span className="flex-1 min-w-0 text-[13px] text-text-primary truncate">
              {nameOf(userId)}
              {userId === selfId && <span className="text-text-muted"> (you)</span>}
            </span>
            {userId === channel.createdBy && (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase text-accent-primary">
                <Crown className="w-3 h-3" aria-hidden="true" /> Admin
              </span>
            )}
            {isAdmin && userId !== selfId && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => onRemove(userId))}
                className="p-1.5 rounded-md text-text-muted hover:text-error hover:bg-error/10 cursor-pointer"
                aria-label={`Remove ${nameOf(userId)}`}
                title="Remove from the group"
              >
                <UserMinus className="w-3.5 h-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>

      {!archived && (
        <div className="space-y-2 border-t border-border-subtle pt-3">
          {!showAdd ? (
            <button
              type="button"
              onClick={() => setShowAdd(true)}
              disabled={candidates.length === 0}
              className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-accent-primary hover:underline cursor-pointer disabled:opacity-50 disabled:no-underline disabled:cursor-default"
            >
              <UserPlus className="w-3.5 h-3.5" /> {candidates.length === 0 ? "Everyone is already here" : "Add people"}
            </button>
          ) : (
            <>
              <MemberPicker
                members={candidates}
                online={online}
                selected={adding}
                onToggle={(userId) =>
                  setAdding((ids) => (ids.includes(userId) ? ids.filter((id) => id !== userId) : [...ids, userId]))
                }
                emptyText="Everyone is already here."
                disabled={busy}
              />
              <button
                type="button"
                disabled={busy || adding.length === 0}
                onClick={() =>
                  void run(
                    () => onAdd(adding),
                    () => {
                      setAdding([]);
                      setShowAdd(false);
                    }
                  )
                }
                className="h-8 px-3 rounded-lg bg-accent-primary hover:bg-accent-hover text-white text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {busy && <Loader2 className="w-3 h-3 animate-spin" />} Add {adding.length > 0 ? adding.length : ""}
              </button>
            </>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="text-[12px] text-error">
          {error}
        </p>
      )}

      {selfId && memberIds.includes(selfId) && (
        <div className="border-t border-border-subtle pt-3">
          {!confirmLeave ? (
            <button
              type="button"
              onClick={() => setConfirmLeave(true)}
              className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-error hover:underline cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" /> Leave group
            </button>
          ) : (
            <div className="space-y-2">
              <p className="text-[12px] text-text-secondary">
                You will lose access to this group's messages.
                {isAdmin && memberIds.length > 1 && " The next member becomes its admin."}
                {memberIds.length === 1 && " You are the last member, so the group will be archived."}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(() => onRemove(selfId), onClose)}
                  className="h-8 px-3 rounded-lg bg-error/15 text-error text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {busy && <Loader2 className="w-3 h-3 animate-spin" />} Leave
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmLeave(false)}
                  className="h-8 px-3 rounded-lg border border-border-default text-text-secondary text-[12px] font-semibold cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Shell>
  );
};
