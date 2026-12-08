import React from "react";
import { Plus, NotebookPen } from "lucide-react";

interface DocumentEmptyStateProps {
  onUploadClick: () => void;
  /** Optional: offer writing a note as well as uploading a file. */
  onNoteClick?: () => void;
}

export const DocumentEmptyState: React.FC<DocumentEmptyStateProps> = ({ onUploadClick, onNoteClick }) => {
  return (
    <div className="sheet px-8 py-14 flex flex-col items-center justify-center text-center gap-5 animate-in fade-in duration-300">
      <div className="max-w-md space-y-2">
        <h2 className="section-title">No documents yet</h2>
        <p className="font-read text-[15px] leading-relaxed text-text-secondary">
          Upload a PDF or Word file, or write a note. Everything here becomes searchable for the whole team.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2.5">
        {onNoteClick && (
          <button type="button" onClick={onNoteClick} className="btn-quiet">
            <NotebookPen className="w-4 h-4" />
            <span>New note</span>
          </button>
        )}
        <button type="button" onClick={onUploadClick} className="btn-ink">
          <Plus className="w-4 h-4" />
          <span>Upload document</span>
        </button>
      </div>
    </div>
  );
};
