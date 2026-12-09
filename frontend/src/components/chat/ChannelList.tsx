import React, { useState } from "react";
import { Archive, ChevronDown, ChevronRight, Loader2, Lock, Plus, RotateCcw } from "lucide-react";
import type { ChatChannel } from "../../types/chat.types";
import type { WorkspaceMember } from "../../types/workspace.types";
import type { LoadStatus } from "../../utils/chat-state";
import { ChatAvatar } from "./ChatAvatar";
import { channelSections, channelTitle, channelTypeOf, dmPartnerId, unreadBadge, unreadLabel } from "../../utils/chat";

interface ChannelListProps {
  channels: ChatChannel[];
  status: LoadStatus;
  error: string | null;
  activeId: string | null;
  unread: Record<string, number>;
  /** Unread mentions of the user per channel (PR 5). */
  mentions: Record<string, number>;
  online: string[];
  members: WorkspaceMember[] | undefined;
  selfId: string | null;
  nameOf: (userId: string) => string;
  onSelect: (channelId: string) => void;
  onCreate: () => void;
  onNewDirectMessage: () => void;
  onRetry: () => void;
}

const ChannelRow: React.FC<{
  channel: ChatChannel;
  title: string;
  active: boolean;
  unread: number | undefined;
  mentions: number | undefined;
  /** The other person of a direct message. */
  partnerId?: string | null;
  online?: boolean;
  onSelect: (id: string) => void;
}> = ({ channel, title, active, unread, mentions, partnerId, online, onSelect }) => {
  const type = channelTypeOf(channel);
  const badge = active ? null : unreadBadge(unread);
  const mentionBadge = active ? null : unreadBadge(mentions);
  return (
    <button
      type="button"
      onClick={() => onSelect(channel._id)}
      aria-current={active ? "page" : undefined}
      aria-label={active ? undefined : unreadLabel(title, unread, mentions)}
      className={`w-full flex items-center gap-2 px-2 py-[6px] rounded-[5px] text-left text-[14px] cursor-pointer transition-colors ${
        active
          ? "bg-bg-elevated text-text-primary font-[650] shadow-[inset_0_0_0_1px_var(--border-subtle)]"
          : channel.archivedAt
            ? "text-text-muted hover:bg-text-primary/[0.045]"
            : badge || mentionBadge
              ? "text-text-primary font-semibold hover:bg-text-primary/[0.045]"
              : "text-text-secondary font-medium hover:bg-text-primary/[0.045] hover:text-text-primary"
      }`}
    >
      {channel.archivedAt ? (
        <Archive className="w-3.5 h-3.5 shrink-0 text-text-muted" aria-hidden="true" />
      ) : type === "private" ? (
        <Lock className="w-3.5 h-3.5 shrink-0 text-text-muted" aria-hidden="true" />
      ) : type === "dm" ? (
        <ChatAvatar name={title} seed={partnerId} size={22} online={online} />
      ) : (
        <span className="w-3.5 shrink-0 text-center font-bold text-text-muted" aria-hidden="true">
          #
        </span>
      )}
      <span className="truncate flex-1">{title}</span>
      {mentionBadge ? (
        <span className="tag tag-pink shrink-0 tabular-nums" title="Mentions of you">
          @{mentionBadge}
        </span>
      ) : (
        badge && (
          <span className="min-w-[19px] h-[18px] px-1.5 rounded-full bg-accent-primary text-on-accent text-[11px] font-bold leading-none flex items-center justify-center shrink-0 tabular-nums">
            {badge}
          </span>
        )
      )}
    </button>
  );
};

const SectionHeader: React.FC<{ title: string; actionLabel?: string; onAction?: () => void; disabled?: boolean }> = ({
  title,
  actionLabel,
  onAction,
  disabled,
}) => (
  <div className="flex items-center justify-between pl-2 pb-1 min-h-6">
    <span className="text-[12px] font-medium text-text-muted">{title}</span>
    {onAction && (
      <button
        type="button"
        onClick={onAction}
        disabled={disabled}
        className="w-6 h-6 grid place-items-center rounded-md text-text-muted hover:text-text-primary hover:bg-text-primary/[0.06] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        aria-label={actionLabel}
        title={actionLabel}
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
    )}
  </div>
);

/**
 * The sidebar of Team Chat (Phase 7): public channels, private groups, direct
 * messages (with the other person's online dot), unread badges, archived
 * channels and who is online.
 */
export const ChannelList: React.FC<ChannelListProps> = ({
  channels,
  status,
  error,
  activeId,
  unread,
  mentions,
  online,
  members,
  selfId,
  nameOf,
  onSelect,
  onCreate,
  onNewDirectMessage,
  onRetry,
}) => {
  const [showArchived, setShowArchived] = useState(false);
  const sections = channelSections(channels, selfId, nameOf);
  const onlineMembers = (members ?? []).filter((m) => online.includes(m.userId));
  const ready = status === "ready";
  const row = (channel: ChatChannel) => {
    const partner = channelTypeOf(channel) === "dm" ? dmPartnerId(channel, selfId) : null;
    return (
      <ChannelRow
        key={channel._id}
        channel={channel}
        title={channelTitle(channel, selfId, nameOf)}
        active={channel._id === activeId}
        unread={unread[channel._id]}
        mentions={mentions[channel._id]}
        partnerId={partner}
        online={partner ? online.includes(partner) : undefined}
        onSelect={onSelect}
      />
    );
  };

  return (
    <nav aria-label="Channels" className="flex flex-col gap-5 min-h-0">
      <div className="space-y-0.5">
        <SectionHeader title="Channels" actionLabel="New channel" onAction={onCreate} disabled={!ready} />
        {status === "loading" && (
          <div className="flex items-center gap-2 px-2 py-2 text-[13px] text-text-muted">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading channels…
          </div>
        )}
        {status === "error" && (
          <div className="px-2 py-2 space-y-2">
            <p className="text-[13px] text-error">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="link-ink inline-flex items-center gap-1.5 text-[13px]"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" /> Try again
            </button>
          </div>
        )}
        {sections.channels.map(row)}
      </div>

      {ready && sections.groups.length > 0 && (
        <div className="space-y-0.5">
          <SectionHeader title="Private groups" />
          {sections.groups.map(row)}
        </div>
      )}

      {ready && (
        <div className="space-y-0.5">
          <SectionHeader title="Direct messages" actionLabel="New direct message" onAction={onNewDirectMessage} />
          {sections.directMessages.length === 0 && (
            <button
              type="button"
              onClick={onNewDirectMessage}
              className="px-2 py-1 text-left text-[13px] text-text-muted hover:text-text-primary cursor-pointer"
            >
              Message someone directly…
            </button>
          )}
          {sections.directMessages.map(row)}
        </div>
      )}

      {sections.archived.length > 0 && (
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            aria-expanded={showArchived}
            className="flex items-center gap-1 pl-1.5 pb-1 text-[12px] font-medium text-text-muted hover:text-text-primary cursor-pointer"
          >
            {showArchived ? <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" /> : <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />}
            Archived ({sections.archived.length})
          </button>
          {showArchived && sections.archived.map(row)}
        </div>
      )}

      <div className="space-y-0.5 border-t border-border-default pt-4">
        <span className="block pl-2 pb-1 text-[12px] font-medium text-text-muted">Online — {onlineMembers.length}</span>
        {onlineMembers.length === 0 && <p className="px-2 text-[13px] text-text-muted">Nobody else right now.</p>}
        {onlineMembers.map((member) => (
          <div key={member.userId} className="flex items-center gap-2 px-2 py-1 text-[13.5px] text-text-secondary">
            <span className="w-2 h-2 rounded-full bg-success shrink-0" aria-hidden="true" />
            <span className="truncate">
              {member.name || member.email}
              {member.userId === selfId && <span className="text-text-muted"> (you)</span>}
            </span>
          </div>
        ))}
      </div>
    </nav>
  );
};
