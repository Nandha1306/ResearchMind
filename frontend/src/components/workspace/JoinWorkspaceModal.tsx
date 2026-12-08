import React, { useState, useEffect } from "react";
import { useWorkspaceStore } from "../../store/workspace.store";
import { X, Loader2, AlertCircle } from "lucide-react";

interface JoinWorkspaceModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const JoinWorkspaceModal: React.FC<JoinWorkspaceModalProps> = ({
  isOpen,
  onClose,
}) => {
  const { joinWorkspace, fetchWorkspaces } = useWorkspaceStore();

  const [inviteCode, setInviteCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setInviteCode("");
      setError(null);
      setSubmitting(false);
    }
  }, [isOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, submitting, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const code = inviteCode.trim().toUpperCase();
    if (!code) {
      setError("Please enter a valid invite code.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await joinWorkspace(code);
      await fetchWorkspaces();
      onClose();
    } catch (err) {
      // The store rethrows `new Error(serverMessage)`, so the server's reason
      // (e.g. "Invalid invite code", "Already a member") is on `err.message`.
      const msg =
        err instanceof Error && err.message
          ? err.message
          : "Failed to join workspace. Check the code and try again.";
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="join-workspace-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim animate-in fade-in duration-200"
    >
      <div className="sheet w-full max-w-md text-text-primary">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 pt-6">
          <div>
            <h2 id="join-workspace-modal-title" className="section-title">
              Join a workspace
            </h2>
            <p className="font-read text-[15px] leading-relaxed text-text-secondary mt-1.5">
              Ask the workspace owner for the invite code. You'll see the team's documents as soon as you join.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close modal"
            className="w-9 h-9 -mr-2 -mt-1.5 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="px-6 pt-5 pb-6 space-y-4">
          {error && (
            <div
              role="alert"
              className="px-3 py-2.5 rounded-lg bg-error/10 border border-error/30 text-[13.5px] text-error flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="join-invite-code" className="label-paper">
              Invite code
            </label>
            <input
              id="join-invite-code"
              type="text"
              value={inviteCode}
              onChange={(e) => {
                setInviteCode(e.target.value.toUpperCase());
                if (error) setError(null);
              }}
              disabled={submitting}
              placeholder="e.g. K3F9Q2XZ"
              autoComplete="off"
              spellCheck={false}
              className="input-paper h-12 px-3 font-display text-[22px] tracking-[0.2em] uppercase placeholder:font-sans placeholder:font-normal placeholder:[font-stretch:100%] placeholder:text-[15px] placeholder:tracking-normal"
              autoFocus
            />
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button type="button" onClick={onClose} disabled={submitting} className="btn-quiet">
              Cancel
            </button>
            <button type="submit" disabled={submitting || !inviteCode.trim()} className="btn-ink">
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Joining...</span>
                </>
              ) : (
                <span>Join workspace</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
