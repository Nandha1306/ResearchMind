import React, { useState } from "react";
import { Check, Search } from "lucide-react";
import type { WorkspaceMember } from "../../types/workspace.types";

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
        <div className="flex items-center gap-2 rounded-lg border border-border-default bg-bg-base px-2.5">
          <Search className="w-3.5 h-3.5 text-text-muted" aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search people"
            aria-label="Search people"
            className="flex-1 bg-transparent py-1.5 text-[13px] text-text-primary outline-none"
          />
        </div>
      )}
      <ul className="max-h-60 overflow-y-auto space-y-0.5" role={multiple ? "group" : "listbox"} aria-label="People">
        {members.length === 0 && <li className="px-2 py-3 text-[12px] text-text-muted">{emptyText}</li>}
        {members.length > 0 && shown.length === 0 && <li className="px-2 py-3 text-[12px] text-text-muted">Nobody matches.</li>}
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
                className={`w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left cursor-pointer disabled:opacity-50 ${
                  checked ? "bg-accent-bg" : "hover:bg-bg-elevated"
                }`}
              >
                <span className="relative w-7 h-7 rounded-lg bg-accent-bg text-accent-primary text-[11px] font-bold flex items-center justify-center shrink-0">
                  {label.charAt(0).toUpperCase()}
                  {isOn && (
                    <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-success border-2 border-bg-surface" />
                  )}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-[13px] text-text-primary truncate">{label}</span>
                  {member.name && <span className="block text-[11px] text-text-muted truncate">{member.email}</span>}
                </span>
                {multiple && (
                  <span
                    className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                      checked ? "bg-accent-primary border-accent-primary text-white" : "border-border-default"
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
