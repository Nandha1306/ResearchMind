import React, { useState } from "react";
import { Archive, ChevronDown, ChevronRight, Hash, Loader2, Plus, RotateCcw } from "lucide-react";
import type { ChatChannel } from "../../types/chat.types";
import type { WorkspaceMember } from "../../types/workspace.types";
import type { LoadStatus } from "../../utils/chat-state";

interface ChannelListProps {
  channels: ChatChannel[];
  status: LoadStatus;
  error: string | null;
  activeId: string | null;
  online: string[];
  members: WorkspaceMember[] | undefined;
  selfId: string | null;
  onSelect: (channelId: string) => void;
  onCreate: () => void;
  onRetry: () => void;
}

const ChannelButton: React.FC<{ channel: ChatChannel; active: boolean; onSelect: (id: string) => void }> = ({
  channel,
  active,
  onSelect,
}) => (
  <button
    type="button"
    onClick={() => onSelect(channel._id)}
    aria-current={active ? "page" : undefined}
    className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-[13px] cursor-pointer transition-colors ${
      active
        ? "bg-accent-bg text-accent-primary font-semibold"
        : channel.archivedAt
          ? "text-text-muted hover:bg-bg-elevated"
          : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary"
    }`}
  >
    {channel.archivedAt ? <Archive className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> : <Hash className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
    <span className="truncate">{channel.name}</span>
  </button>
);

/** Channels of the workspace and who is online (Phase 7). */
export const ChannelList: React.FC<ChannelListProps> = ({
  channels,
  status,
  error,
  activeId,
  online,
  members,
  selfId,
  onSelect,
  onCreate,
  onRetry,
}) => {
  const [showArchived, setShowArchived] = useState(false);
  const active = channels.filter((c) => !c.archivedAt);
  const archived = channels.filter((c) => c.archivedAt);
  const onlineMembers = (members ?? []).filter((m) => online.includes(m.userId));

  return (
    <nav aria-label="Channels" className="flex flex-col gap-4 min-h-0">
      <div className="space-y-1">
        <div className="flex items-center justify-between px-2.5 pb-1">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Channels</span>
          <button
            type="button"
            onClick={onCreate}
            disabled={status !== "ready"}
            className="p-1 rounded-md text-text-muted hover:text-accent-primary hover:bg-accent-bg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            aria-label="New channel"
            title="New channel"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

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
        {active.map((channel) => (
          <ChannelButton key={channel._id} channel={channel} active={channel._id === activeId} onSelect={onSelect} />
        ))}

        {archived.length > 0 && (
          <div className="pt-2">
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              aria-expanded={showArchived}
              className="flex items-center gap-1 px-2.5 text-[11px] font-semibold text-text-muted hover:text-text-secondary cursor-pointer"
            >
              {showArchived ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
              Archived ({archived.length})
            </button>
            {showArchived &&
              archived.map((channel) => (
                <ChannelButton key={channel._id} channel={channel} active={channel._id === activeId} onSelect={onSelect} />
              ))}
          </div>
        )}
      </div>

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
