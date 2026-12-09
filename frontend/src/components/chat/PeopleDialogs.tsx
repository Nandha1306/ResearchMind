import React, { useState } from "react";
import { Crown, Loader2, LogOut, UserMinus, UserPlus, X } from "lucide-react";
import type { ChatChannel } from "../../types/chat.types";
import type { WorkspaceMember } from "../../types/workspace.types";
import { MemberPicker } from "./MemberPicker";
import { ChatAvatar } from "./ChatAvatar";

const Shell: React.FC<{ title: string; busy: boolean; onClose: () => void; children: React.ReactNode }> = ({
  title,
  busy,
  onClose,
  children,
}) => (
  <div
    className="fixed inset-0 z-50 bg-scrim flex items-center justify-center p-4"
    role="presentation"
    onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="sheet w-full max-w-md max-h-[90vh] overflow-y-auto p-6 space-y-4"
      onKeyDown={(event) => event.key === "Escape" && !busy && onClose()}
    >
      <div className="flex items-center justify-between">
        <h2 className="section-title">{title}</h2>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="w-8 h-8 -mr-1.5 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] cursor-pointer"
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
      <p className="text-[13.5px] text-text-secondary">Only the two of you can see the conversation.</p>
      <MemberPicker
        members={people}
        online={online}
        onPick={(userId) => void pick(userId)}
        emptyText="Nobody else is in this workspace yet. Invite someone with the workspace's invite code."
        disabled={busy}
      />
      {busy && (
        <p className="flex items-center gap-2 text-[13px] text-text-muted">
          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Opening…
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-error/10 px-3 py-2 text-[13px] text-error">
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
          <li key={userId} className="flex items-center gap-2.5 px-2 py-1.5 rounded-[5px] hover:bg-text-primary/[0.045]">
            <ChatAvatar name={nameOf(userId)} seed={userId} size={30} online={online.includes(userId)} />
            <span className="flex-1 min-w-0 text-[14px] text-text-primary truncate">
              {nameOf(userId)}
              {userId === selfId && <span className="text-text-muted"> (you)</span>}
            </span>
            {userId === channel.createdBy && (
              <span className="tag tag-plain">
                <Crown className="w-3 h-3" aria-hidden="true" /> Admin
              </span>
            )}
            {isAdmin && userId !== selfId && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => onRemove(userId))}
                className="w-7 h-7 grid place-items-center rounded-md text-text-secondary hover:text-error hover:bg-error/10 cursor-pointer"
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
        <div className="space-y-3 border-t border-border-default pt-4">
          {!showAdd ? (
            <button
              type="button"
              onClick={() => setShowAdd(true)}
              disabled={candidates.length === 0}
              className="btn-quiet btn-sm"
            >
              <UserPlus className="w-3.5 h-3.5" aria-hidden="true" /> {candidates.length === 0 ? "Everyone is already here" : "Add people"}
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
                className="btn-ink btn-sm"
              >
                {busy && <Loader2 className="w-3 h-3 animate-spin" />} Add {adding.length > 0 ? adding.length : ""}
              </button>
            </>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-lg bg-error/10 px-3 py-2 text-[13px] text-error">
          {error}
        </p>
      )}

      {selfId && memberIds.includes(selfId) && (
        <div className="border-t border-border-default pt-4">
          {!confirmLeave ? (
            <button
              type="button"
              onClick={() => setConfirmLeave(true)}
              className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-error hover:underline underline-offset-[3px] cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" /> Leave group
            </button>
          ) : (
            <div className="space-y-2">
              <p className="text-[13.5px] text-text-secondary">
                You will lose access to this group's messages.
                {isAdmin && memberIds.length > 1 && " The next member becomes its admin."}
                {memberIds.length === 1 && " You are the last member, so the group will be archived."}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(() => onRemove(selfId), onClose)}
                  className="btn-danger btn-sm"
                >
                  {busy && <Loader2 className="w-3 h-3 animate-spin" />} Leave
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmLeave(false)}
                  className="btn-quiet btn-sm"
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
