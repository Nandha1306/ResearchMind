import React, { useEffect, useState } from "react";
import { X, Loader2, AlertCircle, NotebookPen } from "lucide-react";
import { Button } from "../ui/button";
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
      className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={close}
    >
      <form
        onSubmit={submit}
        className="bg-bg-surface border border-border-default rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl text-text-primary"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-5 border-b border-border-default shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg flex items-center justify-center bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
              <NotebookPen className="w-5 h-5" />
            </div>
            <div>
              <h2 id="create-note-modal-title" className="text-base font-bold">New note</h2>
              <p className="text-[12px] text-text-secondary mt-0.5">
                Write in Markdown. The note is saved with your documents and indexed for search.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={close}
            disabled={isSaving}
            className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer disabled:opacity-50"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="sm:col-span-2 space-y-1 block">
              <span className="text-[12px] font-semibold text-text-secondary">Title</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={MAX_NOTE_TITLE_LENGTH}
                placeholder="e.g. Week 3 meeting summary"
                className="w-full h-9 px-3 text-[13px] bg-bg-elevated border border-border-subtle rounded-lg outline-none focus:border-accent-primary/60"
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-[12px] font-semibold text-text-secondary">Type</span>
              <select
                value={noteType}
                onChange={(e) => setNoteType(e.target.value as NoteType)}
                className="w-full h-9 px-2 text-[13px] bg-bg-elevated border border-border-subtle rounded-lg outline-none focus:border-accent-primary/60"
              >
                {NOTE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {NOTE_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="space-y-1 block">
            <span className="text-[12px] font-semibold text-text-secondary">Content (Markdown)</span>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={MAX_NOTE_CONTENT_LENGTH}
              rows={14}
              placeholder={"## Key points\n\n- ..."}
              className="w-full p-3 text-[13px] font-mono bg-bg-elevated border border-border-subtle rounded-lg outline-none focus:border-accent-primary/60 resize-y"
            />
            <span className="block text-right text-[11px] text-text-muted">
              {content.length.toLocaleString("en-US")} / {MAX_NOTE_CONTENT_LENGTH.toLocaleString("en-US")}
            </span>
          </label>
          {error && (
            <div role="alert" className="p-2.5 rounded-lg bg-destructive/10 border border-destructive/30 text-xs text-destructive flex items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 p-4 border-t border-border-default shrink-0">
          <Button type="button" variant="ghost" onClick={close} disabled={isSaving} className="text-[13px] h-9 px-4">
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={isSaving}
            className="bg-accent-primary hover:bg-accent-hover text-white text-[13px] font-semibold h-9 px-4 rounded-lg flex items-center gap-2"
          >
            {isSaving && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{isSaving ? "Saving..." : "Save note"}</span>
          </Button>
        </div>
      </form>
    </div>
  );
};
