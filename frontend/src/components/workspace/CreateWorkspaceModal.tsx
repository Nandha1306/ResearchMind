import React, { useState, useId } from "react";
import { useWorkspaceStore } from "../../store/workspace.store";
import { X, Loader2, AlertCircle, CheckCircle2 } from "lucide-react";
import { MAX_WORKSPACE_NAME_LENGTH, workspaceNameProblem } from "../../utils/workspace-name";

interface CreateWorkspaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

export const CreateWorkspaceModal: React.FC<CreateWorkspaceModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const nameId = useId();
  const descId = useId();
  const { createWorkspace, fetchWorkspaces } = useWorkspaceStore();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    // ISS-050 (iii): the server's 3..100-character rule.
    const nameProblem = workspaceNameProblem(trimmedName);
    if (nameProblem) {
      setError(nameProblem);
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setSuccessMsg(null);

    try {
      const created = await createWorkspace({
        name: trimmedName,
        description: description.trim() || undefined,
      });

      if (created) {
        /*
         * createWorkspace() appends the new workspace locally, which is enough
         * to render immediately but leaves the list as the only source of
         * truth until the next guard mount. Reconcile with the server so a
         * workspace created elsewhere (another tab, a teammate's invite) is
         * not missing from the switcher.
         *
         * Deliberately not awaited: the success message and close animation
         * must not wait on a network round trip. Failure is non-fatal --
         * fetchWorkspaces() swallows its own errors into store.error, and the
         * optimistic append already shows the workspace the user just made.
         *
         * Safe for WS-001: after a successful create workspaces.length >= 1,
         * so the onboarding guard's `isUndecided` stays false and the mounted
         * dashboard is never torn down to a loading screen.
         */
        void fetchWorkspaces();

        setSuccessMsg(`Workspace "${created.name}" created successfully!`);
        setTimeout(() => {
          setIsSubmitting(false);
          setName("");
          setDescription("");
          setSuccessMsg(null);
          onClose();
          if (onSuccess) onSuccess();
        }, 800);
      }
    } catch (err: any) {
      setError(err.message || "Failed to create workspace.");
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-workspace-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim animate-in fade-in duration-200"
    >
      <div className="sheet w-full max-w-md text-text-primary">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 pt-6">
          <div>
            <h3 id="create-workspace-modal-title" className="section-title">
              New workspace
            </h3>
            <p className="font-read text-[15px] leading-relaxed text-text-secondary mt-1.5">
              One workspace per project. Everything you upload, write and ask stays inside it, visible only to its members.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-9 h-9 -mr-2 -mt-1.5 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="px-6 pt-5 pb-6 space-y-4">
          {/* Error / Success Notifications */}
          {error && (
            <div role="alert" className="px-3 py-2.5 rounded-lg bg-error/10 border border-error/30 text-error text-[13.5px] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div role="status" className="px-3 py-2.5 rounded-lg bg-success/10 border border-success/30 text-success text-[13.5px] flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor={nameId} className="label-paper">
              Workspace name
            </label>
            <input
              id={nameId}
              type="text"
              placeholder="e.g. Solar Microgrid"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={MAX_WORKSPACE_NAME_LENGTH}
              className="input-paper h-10 px-3"
              autoFocus
              required
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor={descId} className="label-paper">
              What is it about? <span className="font-normal text-text-muted">(optional)</span>
            </label>
            <textarea
              id={descId}
              rows={3}
              placeholder="A sentence on the research goal, for the team."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="input-paper px-3 py-2.5 resize-y"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button type="button" onClick={onClose} disabled={isSubmitting} className="btn-quiet">
              Cancel
            </button>
            <button type="submit" disabled={isSubmitting || !name.trim()} className="btn-ink">
              {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
              <span>Create workspace</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
