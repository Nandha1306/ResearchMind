import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Archive, ArchiveRestore, AtSign, Lock, Pencil, UserPlus, Users, X } from "lucide-react";
import { useWorkspaceStore } from "../store/workspace.store";
import { useChat } from "../hooks/useChat";
import { chatUnreadKey } from "../hooks/useChatUnread";
import { useWorkspaceMembers } from "../hooks/useWorkspaceMembers";
import { useIsWorkspaceOwner } from "../hooks/useWorkspaceRole";
import { ChannelList } from "../components/chat/ChannelList";
import { ChannelDialog, type ChannelDialogInput } from "../components/chat/ChannelDialog";
import { DirectMessageDialog, GroupMembersDialog } from "../components/chat/PeopleDialogs";
import { MessageList } from "../components/chat/MessageList";
import { MessageComposer } from "../components/chat/MessageComposer";
import { ChatAvatar } from "../components/chat/ChatAvatar";
import { describeMember } from "../utils/members";
import { mentionPeople } from "../utils/chat-mentions";
import {
  canManageChannel,
  channelReference,
  channelTitle,
  channelTypeOf,
  dmPartnerId,
  sumCounts,
  typingLabel,
  unreadBadge,
} from "../utils/chat";
import type { ChatChannel, ChatConnectionState } from "../types/chat.types";

const CONNECTION: Record<ChatConnectionState, { label: string; tone: string }> = {
  connecting: { label: "Connecting…", tone: "bg-text-muted" },
  live: { label: "Live", tone: "bg-success" },
  reconnecting: { label: "Reconnecting…", tone: "bg-warning" },
  offline: { label: "Offline", tone: "bg-error" },
};

type Dialog =
  | { kind: "channel"; channel: ChatChannel | null }
  | { kind: "dm" }
  | { kind: "members" };

/**
 * Team chat (Phase 7): public channels, private groups and direct messages of
 * the current workspace, with live updates, unread badges, typing and who is
 * online.
 */
export const ChatPage: React.FC = () => {
  const { currentWorkspace } = useWorkspaceStore();
  const workspaceId = currentWorkspace?._id;
  const chat = useChat(workspaceId);
  const { state, channel, selfId } = chat;
  const isOwner = useIsWorkspaceOwner();
  const membersQuery = useWorkspaceMembers(workspaceId);
  const members = membersQuery.isError ? null : membersQuery.data;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // The sidebar's Team Chat badge follows the live counts while this page is open.
  const queryClient = useQueryClient();
  const liveUnread = sumCounts(state.unread);
  const liveMentions = sumCounts(state.mentions);
  useEffect(() => {
    if (!workspaceId || state.channelsStatus !== "ready") return;
    queryClient.setQueryData(chatUnreadKey(workspaceId), { unread: liveUnread, mentions: liveMentions });
  }, [queryClient, workspaceId, state.channelsStatus, liveUnread, liveMentions]);
  const [channelError, setChannelError] = useState<string | null>(null);

  const nameOf = useCallback((userId: string) => describeMember(members, userId)?.label ?? "Member", [members]);
  const others = (members ?? []).filter((m) => m.userId !== selfId);
  const people = useMemo(() => mentionPeople(channel, members, selfId, nameOf), [channel, members, selfId, nameOf]);

  const submitChannel = async (input: ChannelDialogInput) => {
    const editing = dialog?.kind === "channel" ? dialog.channel : null;
    if (!editing) {
      await chat.createChannel({
        name: input.name,
        ...(input.description ? { description: input.description } : {}),
        type: input.type,
        ...(input.type === "private" ? { memberIds: input.memberIds } : {}),
      });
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
  const type = channelTypeOf(channel);
  const manageable = canManageChannel(channel, selfId, isOwner);
  const title = channel ? channelTitle(channel, selfId, nameOf) : "";
  const reference = channel ? channelReference(channel, selfId, nameOf) : "";
  const partner = channel && type === "dm" ? dmPartnerId(channel, selfId) : null;
  const typing = typingLabel(chat.typingUserIds.map(nameOf));
  const problem = state.notice ?? chat.actionError ?? channelError;
  const totalUnread = sumCounts(state.unread);
  const notice = state.mentionNotice;
  const noticeChannel = notice ? state.channels.find((c) => c._id === notice.channelId) : undefined;

  return (
    <div className="h-[calc(100vh-3.5rem)] flex flex-col min-h-0 p-3 md:px-6 md:pt-6 md:pb-5">
      <div className="sheet flex-1 min-h-0 flex overflow-hidden">
        <aside className="hidden md:flex w-56 lg:w-60 shrink-0 flex-col border-r border-border-default px-3 py-5 overflow-y-auto">
          <ChannelList
            channels={state.channels}
            status={state.channelsStatus}
            error={state.channelsError}
            activeId={state.channelId}
            unread={state.unread}
            mentions={state.mentions}
            online={state.online}
            members={members ?? undefined}
            selfId={selfId}
            nameOf={nameOf}
            onSelect={chat.selectChannel}
            onCreate={() => setDialog({ kind: "channel", channel: null })}
            onNewDirectMessage={() => setDialog({ kind: "dm" })}
            onRetry={() => void chat.reloadChannels()}
          />
        </aside>

        <section className="flex-1 min-w-0 flex flex-col">
          <header className="min-h-[72px] shrink-0 flex items-center gap-3 px-5 py-3 border-b border-border-default">
            {/* Small screens: the channel list becomes a picker. */}
            <select
              className="md:hidden max-w-[55%] h-9 pl-2.5 pr-1 rounded-lg border border-border-strong bg-bg-surface text-[14px] text-text-primary"
              value={state.channelId ?? ""}
              onChange={(event) => chat.selectChannel(event.target.value)}
              aria-label="Channel"
            >
              {state.channels.map((c) => {
                const badge = c._id === state.channelId ? null : unreadBadge(state.unread[c._id]);
                const mentioned = c._id === state.channelId ? null : unreadBadge(state.mentions[c._id]);
                return (
                  <option key={c._id} value={c._id}>
                    {channelReference(c, selfId, nameOf)}
                    {c.archivedAt ? " (archived)" : ""}
                    {mentioned ? ` (@${mentioned})` : badge ? ` (${badge})` : ""}
                  </option>
                );
              })}
            </select>
            {totalUnread > 0 && (
              <span className="md:hidden text-[12px] font-semibold text-text-primary whitespace-nowrap">{unreadBadge(totalUnread)} unread</span>
            )}

            {channel && (
              <div className="hidden md:flex items-center gap-3 min-w-0">
                {type === "dm" && <ChatAvatar name={title} seed={partner} size={36} online={partner ? state.online.includes(partner) : false} />}
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    {type === "private" ? (
                      <Lock className="w-4 h-4 text-text-muted shrink-0" aria-hidden="true" />
                    ) : type !== "dm" ? (
                      <span className="font-display text-[24px] leading-none text-text-muted" aria-hidden="true">
                        #
                      </span>
                    ) : null}
                    <h1 className="font-display text-[24px] leading-[1.05] text-text-primary truncate">{title}</h1>
                    {channel.archivedAt && <span className="tag tag-plain shrink-0">Archived</span>}
                  </div>
                  {partner ? (
                    <p className="mt-0.5 inline-flex items-center gap-1.5 text-[13px] text-text-muted">
                      <span
                        className={`w-2 h-2 rounded-full ${state.online.includes(partner) ? "bg-success" : "border border-text-muted"}`}
                        aria-hidden="true"
                      />
                      {state.online.includes(partner) ? "Online" : "Away"}
                    </p>
                  ) : (
                    channel.description && <p className="mt-0.5 text-[13.5px] text-text-muted truncate">{channel.description}</p>
                  )}
                </div>
              </div>
            )}

            <div className="ml-auto flex items-center gap-1">
              {channel && type === "private" && (
                <button
                  type="button"
                  onClick={() => setDialog({ kind: "members" })}
                  className="h-9 px-2.5 rounded-lg text-[13px] font-semibold text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] inline-flex items-center gap-1.5 cursor-pointer tabular-nums"
                  aria-label={`Members (${channel.memberIds?.length ?? 0})`}
                  title="Members"
                >
                  {channel.archivedAt ? <Users className="w-4 h-4" /> : <UserPlus className="w-4 h-4" />}
                  {channel.memberIds?.length ?? 0}
                </button>
              )}
              {manageable && channel && !channel.archivedAt && (
                <button
                  type="button"
                  onClick={() => setDialog({ kind: "channel", channel })}
                  className="w-9 h-9 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] cursor-pointer"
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
                  className="w-9 h-9 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] cursor-pointer"
                  aria-label={channel.archivedAt ? "Restore channel" : "Archive channel"}
                  title={channel.archivedAt ? "Restore channel" : "Archive channel"}
                >
                  {channel.archivedAt ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
                </button>
              )}
              <span
                className="ml-2 inline-flex items-center gap-1.5 text-[12px] font-medium text-text-muted whitespace-nowrap"
                title={state.connection === "live" ? "New messages appear as they are sent" : "Messages appear after reconnecting"}
              >
                <span className={`w-2 h-2 rounded-full ${connection.tone}`} aria-hidden="true" />
                {connection.label}
              </span>
            </div>
          </header>

          {problem && (
            <div role="alert" className="mx-5 mt-3 flex items-start gap-2 rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-[13px] text-error">
              <AlertCircle className="w-4 h-4 shrink-0 mt-px" aria-hidden="true" />
              <span className="flex-1">{problem}</span>
              {!state.notice && (
                <button
                  type="button"
                  onClick={() => {
                    chat.clearActionError();
                    setChannelError(null);
                  }}
                  className="w-6 h-6 -my-0.5 grid place-items-center rounded-md hover:bg-error/15 cursor-pointer"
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
                title={reference}
                messages={state.messages}
                pending={chat.pending}
                status={state.messagesStatus}
                error={state.messagesError}
                hasOlder={state.hasOlder}
                loadingOlder={state.loadingOlder}
                selfId={selfId}
                isOwner={isOwner}
                nameOf={nameOf}
                people={people}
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
                target={reference}
                archived={Boolean(channel.archivedAt)}
                typingLabel={typing}
                people={people}
                onSend={chat.send}
                onTyping={chat.notifyTyping}
              />
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[13.5px] text-text-muted">
              {state.channelsStatus === "loading"
                ? "Loading channels…"
                : state.channelsStatus === "error"
                  ? (state.channelsError ?? "Could not load the channels.")
                  : "No channel selected."}
            </div>
          )}
        </section>
      </div>

      {notice && (
        <div role="status" className="sheet fixed bottom-5 right-5 z-40 flex items-center gap-3 max-w-sm px-4 py-3">
          <span className="w-8 h-8 rounded-full bg-hl-pink text-on-hl grid place-items-center shrink-0" aria-hidden="true">
            <AtSign className="w-4 h-4" />
          </span>
          <p className="flex-1 min-w-0 text-[13.5px] text-text-primary">
            <span className="font-semibold">{nameOf(notice.authorId)}</span> mentioned you
            {noticeChannel ? ` in ${channelReference(noticeChannel, selfId, nameOf)}` : ""}
          </p>
          <button
            type="button"
            onClick={() => chat.selectChannel(notice.channelId)}
            className="btn-ink btn-sm"
          >
            Open
          </button>
          <button
            type="button"
            onClick={chat.dismissMentionNotice}
            className="w-7 h-7 grid place-items-center rounded-md text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] cursor-pointer"
            aria-label="Dismiss"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {dialog?.kind === "channel" && (
        <ChannelDialog
          channel={dialog.channel}
          people={others}
          online={state.online}
          onSubmit={submitChannel}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "dm" && (
        <DirectMessageDialog
          people={others}
          online={state.online}
          onOpen={chat.openDirectMessage}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "members" && channel && type === "private" && (
        <GroupMembersDialog
          channel={channel}
          workspaceMembers={members ?? []}
          online={state.online}
          selfId={selfId}
          nameOf={nameOf}
          onAdd={(userIds) => chat.addMembers(channel._id, userIds)}
          onRemove={(userId) => chat.removeMember(channel._id, userId)}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
};
