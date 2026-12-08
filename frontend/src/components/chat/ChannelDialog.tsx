import React, { useState } from "react";
import { Hash, Loader2, Lock, X } from "lucide-react";
import type { ChatChannel } from "../../types/chat.types";
import type { WorkspaceMember } from "../../types/workspace.types";
import {
  channelDescriptionError,
  channelNameError,
  MAX_CHANNEL_DESCRIPTION_LENGTH,
  MAX_CHANNEL_NAME_LENGTH,
  suggestChannelName,
} from "../../lib/validations/chat.schema";
import { MemberPicker } from "./MemberPicker";

export interface ChannelDialogInput {
  name: string;
  description: string;
  type: "public" | "private";
  memberIds: string[];
}

interface ChannelDialogProps {
  /** null: create a new channel. */
  channel: ChatChannel | null;
  /** Workspace members other than the user, for a new private group. */
  people: WorkspaceMember[];
  online: string[];
  onSubmit: (input: ChannelDialogInput) => Promise<void>;
  onClose: () => void;
}

/** Create a channel or a private group, or rename / describe one (Phase 7). */
export const ChannelDialog: React.FC<ChannelDialogProps> = ({ channel, people, online, onSubmit, onClose }) => {
  const [name, setName] = useState(channel?.name ?? "");
  const [description, setDescription] = useState(channel?.description ?? "");
  const [type, setType] = useState<"public" | "private">(channel?.type === "private" ? "private" : "public");
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const creating = !channel;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const invalid = channelNameError(name) ?? channelDescriptionError(description);
    if (invalid) {
      setError(invalid);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit({ name: name.trim().toLowerCase(), description: description.trim(), type, memberIds });
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  const toggle = (userId: string) =>
    setMemberIds((ids) => (ids.includes(userId) ? ids.filter((id) => id !== userId) : [...ids, userId]));

  const title = creating ? (type === "private" ? "New private group" : "New channel") : `Edit ${channel.type === "private" ? "" : "#"}${channel.name}`;

  return (
    <div
      className="fixed inset-0 z-50 bg-scrim flex items-center justify-center p-4"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && !saving && onClose()}
    >
      <form
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="channel-dialog-title"
        className="sheet w-full max-w-md max-h-[90vh] overflow-y-auto p-6 space-y-5"
        onKeyDown={(event) => event.key === "Escape" && !saving && onClose()}
      >
        <div className="flex items-center justify-between">
          <h2 id="channel-dialog-title" className="section-title">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="w-8 h-8 -mr-1.5 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {creating && (
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Who can see it">
            {(
              [
                ["public", Hash, "Public", "Everyone in the workspace"],
                ["private", Lock, "Private", "Only the people you add"],
              ] as const
            ).map(([value, Icon, label, hint]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={type === value}
                onClick={() => setType(value)}
                className={`text-left rounded-lg border px-3 py-2.5 cursor-pointer transition-colors ${
                  type === value
                    ? "border-text-primary bg-bg-elevated shadow-[inset_0_0_0_1px_var(--text-primary)]"
                    : "border-border-strong hover:border-text-secondary"
                }`}
              >
                <span className="flex items-center gap-1.5 text-[14px] font-semibold text-text-primary">
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" /> {label}
                </span>
                <span className="block text-[12px] text-text-muted mt-0.5">{hint}</span>
              </button>
            ))}
          </div>
        )}

        <label className="block space-y-1.5">
          <span className="label-paper">Name</span>
          <div className="relative">
            <span
              className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted text-[15px] font-semibold pointer-events-none"
              aria-hidden="true"
            >
              {type === "private" ? <Lock className="w-3.5 h-3.5" /> : "#"}
            </span>
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(suggestChannelName(event.target.value))}
              maxLength={MAX_CHANNEL_NAME_LENGTH}
              placeholder={type === "private" ? "design-team" : "research-papers"}
              className="input-paper h-10 pl-8 pr-3"
            />
          </div>
          <span className="block text-[12px] text-text-muted">Lowercase letters, digits and hyphens.</span>
        </label>

        <label className="block space-y-1.5">
          <span className="label-paper">
            Description <span className="font-normal text-text-muted">(optional)</span>
          </span>
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={MAX_CHANNEL_DESCRIPTION_LENGTH}
            rows={2}
            placeholder="What is this about?"
            className="input-paper block resize-none px-3 py-2 leading-normal"
          />
        </label>

        {creating && type === "private" && (
          <div className="space-y-1.5">
            <span className="label-paper">
              Add people <span className="font-normal text-text-muted">({memberIds.length} picked; you are in it)</span>
            </span>
            <MemberPicker
              members={people}
              online={online}
              selected={memberIds}
              onToggle={toggle}
              emptyText="Nobody else is in this workspace yet."
              disabled={saving}
            />
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-lg bg-error/10 px-3 py-2 text-[13px] text-error">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2.5 pt-1">
          <button type="button" onClick={onClose} disabled={saving} className="btn-quiet">
            Cancel
          </button>
          <button type="submit" disabled={saving} className="btn-ink">
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {creating ? (type === "private" ? "Create group" : "Create channel") : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
};
