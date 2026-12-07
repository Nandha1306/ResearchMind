import React, { useState } from "react";
import { Archive, ChevronDown, ChevronRight, Hash, Loader2, Lock, Plus, RotateCcw } from "lucide-react";
import type { ChatChannel } from "../../types/chat.types";
import type { WorkspaceMember } from "../../types/workspace.types";
import type { LoadStatus } from "../../utils/chat-state";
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
  online?: boolean;
  onSelect: (id: string) => void;
}> = ({ channel, title, active, unread, mentions, online, onSelect }) => {
  const type = channelTypeOf(channel);
  const badge = active ? null : unreadBadge(unread);
  const mentionBadge = active ? null : unreadBadge(mentions);
  return (
    <button
      type="button"
      onClick={() => onSelect(channel._id)}
      aria-current={active ? "page" : undefined}
      aria-label={active ? undefined : unreadLabel(title, unread, mentions)}
      className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-[13px] cursor-pointer transition-colors ${
        active
          ? "bg-accent-bg text-accent-primary font-semibold"
          : channel.archivedAt
            ? "text-text-muted hover:bg-bg-elevated"
            : badge
              ? "text-text-primary font-semibold hover:bg-bg-elevated"
              : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary"
      }`}
    >
      {channel.archivedAt ? (
        <Archive className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      ) : type === "private" ? (
        <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      ) : type === "dm" ? (
        <span className="relative w-4 h-4 rounded bg-accent-bg text-accent-primary text-[9px] font-bold flex items-center justify-center shrink-0" aria-hidden="true">
          {title.charAt(0).toUpperCase()}
          <span
            className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full border border-bg-surface ${online ? "bg-success" : "bg-text-muted/60"}`}
          />
        </span>
      ) : (
        <Hash className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      )}
      <span className="truncate flex-1">{title}</span>
      {mentionBadge ? (
        <span
          className="min-w-5 h-5 px-1.5 rounded-full bg-error text-white text-[10px] font-bold flex items-center justify-center shrink-0"
          title="Mentions of you"
        >
          @{mentionBadge}
        </span>
      ) : (
        badge && (
          <span className="min-w-5 h-5 px-1.5 rounded-full bg-accent-primary text-white text-[10px] font-bold flex items-center justify-center shrink-0">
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
  <div className="flex items-center justify-between px-2.5 pb-1">
    <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">{title}</span>
    {onAction && (
      <button
        type="button"
        onClick={onAction}
        disabled={disabled}
        className="p-1 rounded-md text-text-muted hover:text-accent-primary hover:bg-accent-bg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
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
        online={partner ? online.includes(partner) : undefined}
        onSelect={onSelect}
      />
    );
  };

  return (
    <nav aria-label="Channels" className="flex flex-col gap-4 min-h-0">
      <div className="space-y-1">
        <SectionHeader title="Channels" actionLabel="New channel" onAction={onCreate} disabled={!ready} />
        {status === "loading" && (
          <div className="flex items-center gap-2 px-2.5 py-2 text-[12px] text-text-muted">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading channels…
          </div>
        )}
        {status === "error" && (
          <div className="px-2.5 py-2 space-y-2">
            <p className="text-[12px] text-error">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-accent-primary hover:underline cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> Try again
            </button>
          </div>
        )}
        {sections.channels.map(row)}
      </div>

      {ready && sections.groups.length > 0 && (
        <div className="space-y-1">
          <SectionHeader title="Private groups" />
          {sections.groups.map(row)}
        </div>
      )}

      {ready && (
        <div className="space-y-1">
          <SectionHeader title="Direct messages" actionLabel="New direct message" onAction={onNewDirectMessage} />
          {sections.directMessages.length === 0 && (
            <button
              type="button"
              onClick={onNewDirectMessage}
              className="px-2.5 text-left text-[12px] text-text-muted hover:text-accent-primary cursor-pointer"
            >
              Message someone directly…
            </button>
          )}
          {sections.directMessages.map(row)}
        </div>
      )}

      {sections.archived.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            aria-expanded={showArchived}
            className="flex items-center gap-1 px-2.5 text-[11px] font-semibold text-text-muted hover:text-text-secondary cursor-pointer"
          >
            {showArchived ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            Archived ({sections.archived.length})
          </button>
          {showArchived && sections.archived.map(row)}
        </div>
      )}

      <div className="space-y-1 border-t border-border-subtle pt-3">
        <span className="block px-2.5 pb-1 text-[11px] font-bold uppercase tracking-wider text-text-muted">
          Online — {onlineMembers.length}
        </span>
        {onlineMembers.length === 0 && <p className="px-2.5 text-[12px] text-text-muted">Nobody else right now.</p>}
        {onlineMembers.map((member) => (
          <div key={member.userId} className="flex items-center gap-2 px-2.5 py-1 text-[13px] text-text-secondary">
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
