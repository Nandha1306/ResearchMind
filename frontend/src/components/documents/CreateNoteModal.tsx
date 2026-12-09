import React, { useEffect, useState } from "react";
import { X, Loader2, AlertCircle } from "lucide-react";
import {
  NOTE_TYPES,
  NOTE_TYPE_LABELS,
  MAX_NOTE_CONTENT_LENGTH,
  MAX_NOTE_TITLE_LENGTH,
  createNoteFormSchema,
  type NoteType,
} from "../../lib/validations/note.schema";

interface CreateNoteModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreate: (note: { title: string; content: string; noteType: NoteType }) => Promise<void>;
  isSaving: boolean;
}

/** Write a Markdown note (Phase 5). Saved as a document and indexed for search. */
export const CreateNoteModal: React.FC<CreateNoteModalProps> = ({ isOpen, onClose, onCreate, isSaving }) => {
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [noteType, setNoteType] = useState<NoteType>("note");
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setTitle("");
    setContent("");
    setNoteType("note");
    setError(null);
  };

  const close = () => {
    if (isSaving) return;
    reset();
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen && !isSaving) {
        reset();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, isSaving, onClose]);

  if (!isOpen) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsed = createNoteFormSchema.safeParse({ title, content, noteType });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Please check the note.");
      return;
    }
    try {
      await onCreate(parsed.data);
      reset();
      onClose();
    } catch (err) {
      const serverMessage = (err as { response?: { data?: { message?: string } } }).response?.data?.message;
      setError(serverMessage || "Could not save the note. Please try again.");
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-note-modal-title"
      className="fixed inset-0 bg-scrim z-50 flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={close}
    >
      <form
        onSubmit={submit}
        className="sheet w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden text-text-primary"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 border-b border-border-default shrink-0">
          <div>
            <h2 id="create-note-modal-title" className="section-title">New note</h2>
            <p className="text-[13.5px] text-text-muted mt-1">
              Write in Markdown. The note is saved with your documents and indexed for search.
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            disabled={isSaving}
            className="w-9 h-9 -mr-2 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto px-6 py-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="sm:col-span-2 space-y-1.5 block">
              <span className="label-paper">Title</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={MAX_NOTE_TITLE_LENGTH}
                placeholder="e.g. Week 3 meeting summary"
                className="input-paper h-10 px-3 text-[14px]"
              />
            </label>
            <label className="space-y-1.5 block">
              <span className="label-paper">Type</span>
              <select
                value={noteType}
                onChange={(e) => setNoteType(e.target.value as NoteType)}
                className="input-paper h-10 px-2.5 text-[14px] dark:[color-scheme:dark]"
              >
                {NOTE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {NOTE_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="space-y-1.5 block">
            <span className="label-paper">Content (Markdown)</span>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={MAX_NOTE_CONTENT_LENGTH}
              rows={14}
              placeholder={"## Key points\n\n- ..."}
              className="input-paper px-3 py-2.5 text-[13.5px] leading-relaxed font-mono resize-y"
            />
            <span className="block text-right text-[12px] text-text-muted">
              {content.length.toLocaleString("en-US")} / {MAX_NOTE_CONTENT_LENGTH.toLocaleString("en-US")}
            </span>
          </label>
          {error && (
            <div role="alert" className="px-3.5 py-3 rounded-lg bg-error/10 border border-error/30 text-[13.5px] text-error flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2.5 px-6 py-4 border-t border-border-default shrink-0">
          <button type="button" onClick={close} disabled={isSaving} className="btn-quiet">
            Cancel
          </button>
          <button type="submit" disabled={isSaving} className="btn-ink">
            {isSaving && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{isSaving ? "Saving..." : "Save note"}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
