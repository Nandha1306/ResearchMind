import React, { useState } from "react";
import { Check, Search } from "lucide-react";
import type { WorkspaceMember } from "../../types/workspace.types";
import { ChatAvatar } from "./ChatAvatar";

interface MemberPickerProps {
  /** The people who can be picked (already filtered by the caller). */
  members: WorkspaceMember[];
  online: string[];
  /** Multiple choice (checkboxes) when given; otherwise each row is a button (`onPick`). */
  selected?: string[];
  onToggle?: (userId: string) => void;
  onPick?: (userId: string) => void;
  emptyText: string;
  disabled?: boolean;
}

/** A searchable list of workspace members: tick several, or pick one (Phase 7, PR 4). */
export const MemberPicker: React.FC<MemberPickerProps> = ({
  members,
  online,
  selected,
  onToggle,
  onPick,
  emptyText,
  disabled,
}) => {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = members.filter((m) => !q || m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q));
  const multiple = Boolean(selected && onToggle);

  return (
    <div className="space-y-2">
      {members.length > 6 && (
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-muted pointer-events-none" aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search people"
            aria-label="Search people"
            className="input-paper h-9 pl-8 pr-3 text-[14px]"
          />
        </div>
      )}
      <ul className="max-h-60 overflow-y-auto space-y-0.5" role={multiple ? "group" : "listbox"} aria-label="People">
        {members.length === 0 && <li className="px-2 py-3 text-[13px] text-text-muted">{emptyText}</li>}
        {members.length > 0 && shown.length === 0 && <li className="px-2 py-3 text-[13px] text-text-muted">Nobody matches.</li>}
        {shown.map((member) => {
          const isOn = online.includes(member.userId);
          const checked = selected?.includes(member.userId) ?? false;
          const label = member.name || member.email;
          return (
            <li key={member.userId}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => (multiple ? onToggle?.(member.userId) : onPick?.(member.userId))}
                role={multiple ? "checkbox" : "option"}
                aria-checked={multiple ? checked : undefined}
                aria-selected={multiple ? undefined : false}
                className={`w-full flex items-center gap-2.5 px-2 py-1.5 rounded-[5px] text-left cursor-pointer disabled:opacity-50 transition-colors ${
                  checked ? "bg-bg-elevated" : "hover:bg-text-primary/[0.045]"
                }`}
              >
                <ChatAvatar name={label} seed={member.userId} size={30} online={isOn} />
                <span className="flex-1 min-w-0">
                  <span className={`block text-[14px] text-text-primary truncate ${checked ? "font-semibold" : ""}`}>{label}</span>
                  {member.name && <span className="block text-[12px] text-text-muted truncate">{member.email}</span>}
                </span>
                {multiple && (
                  <span
                    className={`w-4 h-4 rounded-[4px] border flex items-center justify-center shrink-0 ${
                      checked ? "bg-accent-primary border-accent-primary text-on-accent" : "border-border-strong bg-bg-surface"
                    }`}
                    aria-hidden="true"
                  >
                    {checked && <Check className="w-3 h-3" />}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};
