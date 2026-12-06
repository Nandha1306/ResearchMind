import React, { useCallback, useState } from "react";
import { AlertCircle, Archive, ArchiveRestore, Hash, MessagesSquare, Pencil, X } from "lucide-react";
import { useWorkspaceStore } from "../store/workspace.store";
import { useChat } from "../hooks/useChat";
import { useWorkspaceMembers } from "../hooks/useWorkspaceMembers";
import { useIsWorkspaceOwner } from "../hooks/useWorkspaceRole";
import { ChannelList } from "../components/chat/ChannelList";
import { ChannelDialog } from "../components/chat/ChannelDialog";
import { MessageList } from "../components/chat/MessageList";
import { MessageComposer } from "../components/chat/MessageComposer";
import { describeMember } from "../utils/members";
import { canManageChannel, typingLabel } from "../utils/chat";
import type { ChatChannel, ChatConnectionState } from "../types/chat.types";

const CONNECTION: Record<ChatConnectionState, { label: string; tone: string }> = {
  connecting: { label: "Connecting…", tone: "bg-text-muted" },
  live: { label: "Live", tone: "bg-success" },
  reconnecting: { label: "Reconnecting…", tone: "bg-amber-400" },
  offline: { label: "Offline", tone: "bg-error" },
};

/**
 * Team chat (Phase 7, PR 3): channels of the current workspace, messages with
 * live updates, typing and who is online.
 */
export const ChatPage: React.FC = () => {
  const { currentWorkspace } = useWorkspaceStore();
  const workspaceId = currentWorkspace?._id;
  const chat = useChat(workspaceId);
  const { state, channel, selfId } = chat;
  const isOwner = useIsWorkspaceOwner();
  const membersQuery = useWorkspaceMembers(workspaceId);
  const members = membersQuery.isError ? null : membersQuery.data;
  const [dialog, setDialog] = useState<{ channel: ChatChannel | null } | null>(null);
  const [channelError, setChannelError] = useState<string | null>(null);

  const authorName = useCallback(
    (userId: string) => describeMember(members, userId)?.label ?? "Member",
    [members]
  );

  const submitDialog = async (input: { name: string; description: string }) => {
    const editing = dialog?.channel;
    if (!editing) {
      await chat.createChannel({ name: input.name, ...(input.description ? { description: input.description } : {}) });
      return;
    }
    const changes: { name?: string; description?: string } = {};
    if (input.name !== editing.name) changes.name = input.name;
    if (input.description !== editing.description) changes.description = input.description;
    if (Object.keys(changes).length > 0) await chat.updateChannel(editing._id, changes);
  };

  const setArchived = async (archived: boolean) => {
    if (!channel) return;
    setChannelError(null);
    try {
      await chat.updateChannel(channel._id, { archived });
    } catch (error) {
      setChannelError((error as Error).message);
    }
  };

  const connection = CONNECTION[state.connection];
  const manageable = canManageChannel(channel, selfId, isOwner);
  const typing = typingLabel(chat.typingUserIds.map(authorName));
  const problem = state.notice ?? chat.actionError ?? channelError;

  return (
    <div className="h-[calc(100vh-3.5rem)] flex min-h-0 bg-bg-base">
      <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-border-default bg-bg-surface/40 p-3 overflow-y-auto">
        <div className="flex items-center gap-2 px-2.5 pb-4">
          <MessagesSquare className="w-4 h-4 text-accent-primary" aria-hidden="true" />
          <span className="text-[14px] font-bold text-text-primary truncate">{currentWorkspace?.name ?? "Team chat"}</span>
        </div>
        <ChannelList
          channels={state.channels}
          status={state.channelsStatus}
          error={state.channelsError}
          activeId={state.channelId}
          online={state.online}
          members={members ?? undefined}
          selfId={selfId}
          onSelect={chat.selectChannel}
          onCreate={() => setDialog({ channel: null })}
          onRetry={() => void chat.reloadChannels()}
        />
      </aside>

      <section className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 shrink-0 flex items-center gap-3 px-4 border-b border-border-default">
          {/* Small screens: the channel list becomes a picker. */}
          <select
            className="md:hidden bg-bg-surface border border-border-default rounded-lg px-2 py-1 text-[13px] text-text-primary"
            value={state.channelId ?? ""}
            onChange={(event) => chat.selectChannel(event.target.value)}
            aria-label="Channel"
          >
            {state.channels.map((c) => (
              <option key={c._id} value={c._id}>
                #{c.name}
                {c.archivedAt ? " (archived)" : ""}
              </option>
            ))}
          </select>

          {channel && (
            <div className="hidden md:flex items-center gap-2 min-w-0">
              <Hash className="w-4 h-4 text-text-muted shrink-0" aria-hidden="true" />
              <h1 className="text-[15px] font-bold text-text-primary truncate">{channel.name}</h1>
              {channel.archivedAt && (
                <span className="text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-bg-elevated text-text-muted border border-border-subtle">
                  Archived
                </span>
              )}
              {channel.description && (
                <span className="text-[12px] text-text-muted truncate border-l border-border-subtle pl-2">{channel.description}</span>
              )}
            </div>
          )}

          <div className="ml-auto flex items-center gap-1.5">
            {manageable && channel && !channel.archivedAt && (
              <button
                type="button"
                onClick={() => setDialog({ channel })}
                className="p-2 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-elevated cursor-pointer"
                aria-label="Edit channel"
                title="Edit channel"
              >
                <Pencil className="w-4 h-4" />
              </button>
            )}
            {manageable && channel && (
              <button
                type="button"
                onClick={() => void setArchived(!channel.archivedAt)}
                className="p-2 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-elevated cursor-pointer"
                aria-label={channel.archivedAt ? "Restore channel" : "Archive channel"}
                title={channel.archivedAt ? "Restore channel" : "Archive channel"}
              >
                {channel.archivedAt ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
              </button>
            )}
            <span
              className="ml-1 inline-flex items-center gap-1.5 text-[11px] font-semibold text-text-secondary px-2 py-1 rounded-full border border-border-subtle bg-bg-surface"
              title={state.connection === "live" ? "New messages appear as they are sent" : "Messages appear after reconnecting"}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${connection.tone}`} aria-hidden="true" />
              {connection.label}
            </span>
          </div>
        </header>

        {problem && (
          <div role="alert" className="mx-4 mt-3 flex items-start gap-2 rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-[12px] text-error">
            <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
            <span className="flex-1">{problem}</span>
            {!state.notice && (
              <button
                type="button"
                onClick={() => {
                  chat.clearActionError();
                  setChannelError(null);
                }}
                className="p-0.5 rounded hover:bg-error/20 cursor-pointer"
                aria-label="Dismiss"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {channel ? (
          <>
            <MessageList
              channel={channel}
              messages={state.messages}
              pending={chat.pending}
              status={state.messagesStatus}
              error={state.messagesError}
              hasOlder={state.hasOlder}
              loadingOlder={state.loadingOlder}
              selfId={selfId}
              isOwner={isOwner}
              nameOf={authorName}
              onLoadOlder={() => void chat.loadOlder()}
              onRetryLoad={() => void chat.reloadMessages()}
              onEdit={chat.edit}
              onDelete={chat.remove}
              onReact={chat.react}
              onRetrySend={chat.retry}
              onDiscard={chat.discard}
            />
            <MessageComposer
              key={channel._id}
              channelName={channel.name}
              archived={Boolean(channel.archivedAt)}
              typingLabel={typing}
              onSend={chat.send}
              onTyping={chat.notifyTyping}
            />
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center text-[13px] text-text-muted">
            {state.channelsStatus === "loading"
              ? "Loading channels…"
              : state.channelsStatus === "error"
                ? (state.channelsError ?? "Could not load the channels.")
                : "No channel selected."}
          </div>
        )}
      </section>

      {dialog && <ChannelDialog channel={dialog.channel} onSubmit={submitDialog} onClose={() => setDialog(null)} />}
    </div>
  );
};
