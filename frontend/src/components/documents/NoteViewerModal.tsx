import React, { useEffect } from "react";
import { X, Loader2, AlertCircle, NotebookPen } from "lucide-react";
import type { DocumentItem } from "../../types/document.types";
import { useDocumentContent } from "../../hooks/useDocuments";
import { MathMarkdown } from "../ui/MathMarkdown";
import { NOTE_TYPE_LABELS } from "../../lib/validations/note.schema";
import { formatDocumentDate } from "../../utils/fileUtils";

interface NoteViewerModalProps {
  document: DocumentItem;
  onClose: () => void;
}

/**
 * Read-only view of a note (Phase 5). The text is loaded with
 * GET /api/documents/:id (the list never carries text) and rendered with the
 * hardened Markdown renderer used for AI answers (no raw HTML, no images,
 * safe links; ARC-002).
 */
export const NoteViewerModal: React.FC<NoteViewerModalProps> = ({ document: note, onClose }) => {
  const { data, isLoading, isError } = useDocumentContent(note._id);
  const typeLabel = NOTE_TYPE_LABELS[note.noteType ?? "note"] ?? "Note";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="note-viewer-title"
      className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="bg-bg-surface border border-border-default rounded-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl text-text-primary"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 p-5 border-b border-border-default shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
              <NotebookPen className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="note-viewer-title" className="text-base font-bold truncate" title={note.originalName}>
                {note.originalName}
              </h2>
              <p className="text-[12px] text-text-secondary mt-0.5">
                {typeLabel} · {formatDocumentDate(note.createdAt)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-5">
          {isLoading ? (
            <div className="flex items-center gap-2 text-text-secondary text-xs py-10 justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-accent-primary" />
              <span>Loading note...</span>
            </div>
          ) : isError || !data ? (
            <div role="alert" className="flex items-center gap-2 text-xs text-destructive py-10 justify-center">
              <AlertCircle className="w-4 h-4" />
              <span>Could not load this note. Please try again.</span>
            </div>
          ) : (
            // A saved literature review (Phase 6) is plain Markdown: its escaped
            // brackets and `$` amounts must not be read as LaTeX.
            <MathMarkdown
              content={data.extractedText ?? ""}
              math={note.noteType !== "literature_review"}
              className="text-[13px] leading-relaxed"
            />
          )}
        </div>
      </div>
    </div>
  );
};
