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
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && !saving && onClose()}
    >
      <form
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="channel-dialog-title"
        className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-bg-surface border border-border-default rounded-xl shadow-2xl p-5 space-y-4"
        onKeyDown={(event) => event.key === "Escape" && !saving && onClose()}
      >
        <div className="flex items-center justify-between">
          <h2 id="channel-dialog-title" className="text-base font-bold text-text-primary">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-elevated cursor-pointer"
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
                className={`text-left rounded-lg border px-3 py-2 cursor-pointer ${
                  type === value ? "border-accent-primary bg-accent-bg" : "border-border-default hover:bg-bg-elevated"
                }`}
              >
                <span className="flex items-center gap-1.5 text-[13px] font-semibold text-text-primary">
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" /> {label}
                </span>
                <span className="block text-[11px] text-text-muted">{hint}</span>
              </button>
            ))}
          </div>
        )}

        <label className="block space-y-1.5">
          <span className="text-[12px] font-semibold text-text-secondary">Name</span>
          <div className="flex items-center rounded-lg border border-border-default bg-bg-base focus-within:border-accent-primary">
            <span className="pl-3 text-text-muted text-[13px]">{type === "private" ? <Lock className="w-3.5 h-3.5" /> : "#"}</span>
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(suggestChannelName(event.target.value))}
              maxLength={MAX_CHANNEL_NAME_LENGTH}
              placeholder={type === "private" ? "design-team" : "research-papers"}
              className="flex-1 bg-transparent px-1.5 py-2 text-[13px] text-text-primary outline-none"
            />
          </div>
          <span className="block text-[11px] text-text-muted">Lowercase letters, digits and hyphens.</span>
        </label>

        <label className="block space-y-1.5">
          <span className="text-[12px] font-semibold text-text-secondary">
            Description <span className="font-normal text-text-muted">(optional)</span>
          </span>
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={MAX_CHANNEL_DESCRIPTION_LENGTH}
            rows={2}
            placeholder="What is this about?"
            className="w-full resize-none rounded-lg border border-border-default bg-bg-base px-3 py-2 text-[13px] text-text-primary outline-none focus:border-accent-primary"
          />
        </label>

        {creating && type === "private" && (
          <div className="space-y-1.5">
            <span className="block text-[12px] font-semibold text-text-secondary">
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
          <p role="alert" className="text-[12px] text-error">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="h-9 px-4 rounded-lg border border-border-default text-[13px] font-semibold text-text-secondary hover:bg-bg-elevated cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="h-9 px-4 rounded-lg bg-accent-primary hover:bg-accent-hover text-white text-[13px] font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {creating ? (type === "private" ? "Create group" : "Create channel") : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
};
