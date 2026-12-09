import React, { useEffect } from "react";
import { X, Loader2, AlertCircle } from "lucide-react";
import { FileTypeGlyph } from "./DocumentCard";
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
      className="fixed inset-0 bg-scrim z-50 flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="sheet w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden text-text-primary"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 border-b border-border-default shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <FileTypeGlyph fileType="note" />
            <div className="min-w-0">
              <h2 id="note-viewer-title" className="section-title truncate" title={note.originalName}>
                {note.originalName}
              </h2>
              <p className="text-[13.5px] text-text-muted mt-0.5">
                {typeLabel} · {formatDocumentDate(note.createdAt)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 -mr-2 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] transition-colors cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto px-6 sm:px-8 py-6">
          {isLoading ? (
            <div className="flex items-center gap-2 text-text-muted text-[13.5px] py-10 justify-center">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>Loading note...</span>
            </div>
          ) : isError || !data ? (
            <div role="alert" className="flex items-center gap-2 text-[13.5px] text-error py-10 justify-center">
              <AlertCircle className="w-4 h-4" />
              <span>Could not load this note. Please try again.</span>
            </div>
          ) : (
            // A saved literature review (Phase 6) is plain Markdown: its escaped
            // brackets and `$` amounts must not be read as LaTeX.
            <MathMarkdown
              content={data.extractedText ?? ""}
              math={note.noteType !== "literature_review"}
              className="prose-read text-text-primary"
            />
          )}
        </div>
      </div>
    </div>
  );
};
