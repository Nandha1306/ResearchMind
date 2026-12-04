import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Check, FileText, Loader2, Search } from "lucide-react";
import type { DocumentItem } from "../../types/document.types";
import { ListTruncatedNotice } from "../ui/ListTruncatedNotice";

interface ReviewPaperPickerProps {
  documents: DocumentItem[];
  loading: boolean;
  error: Error | null;
  /** The workspace has more documents than the list could load. */
  truncated: boolean;
  /** Selected document ids, in selection order (P1, P2, …). */
  selected: string[];
  max: number;
  disabled: boolean;
  onToggle: (documentId: string) => void;
}

const STATUS_NOTE: Partial<Record<DocumentItem["embeddingStatus"], string>> = {
  failed: "Processing failed: it may be skipped",
};

/**
 * Choose the papers to review: uploaded PDFs and DOCX files (notes cannot be
 * reviewed). The selection order is the paper order in the review.
 */
export const ReviewPaperPicker: React.FC<ReviewPaperPickerProps> = ({
  documents,
  loading,
  error,
  truncated,
  selected,
  max,
  disabled,
  onToggle,
}) => {
  const [filter, setFilter] = useState("");
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle ? documents.filter((doc) => doc.originalName.toLowerCase().includes(needle)) : documents;
  }, [documents, filter]);
  const full = selected.length >= max;

  if (loading) {
    return (
      <div className="py-10 flex flex-col items-center gap-2 text-text-secondary">
        <Loader2 className="w-5 h-5 animate-spin text-accent-primary" aria-hidden="true" />
        <span className="text-[11px]">Loading your papers…</span>
      </div>
    );
  }
  if (error) {
    return <p className="py-6 text-center text-[12px] text-error">Your documents could not be loaded. Please refresh the page.</p>;
  }
  if (documents.length === 0) {
    return (
      <div className="py-8 text-center space-y-2">
        <FileText className="w-6 h-6 mx-auto text-text-muted" aria-hidden="true" />
        <p className="text-[12.5px] text-text-secondary">There are no uploaded papers in this workspace yet.</p>
        <Link to="/dashboard/documents" className="text-[12px] font-semibold text-accent-primary hover:underline">
          Upload PDF or DOCX papers
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 px-3 h-9 rounded-lg bg-bg-elevated border border-border-subtle focus-within:border-accent-primary">
        <Search className="w-3.5 h-3.5 text-text-muted" aria-hidden="true" />
        <label htmlFor="review-paper-filter" className="sr-only">
          Filter papers by name
        </label>
        <input
          id="review-paper-filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter papers by name"
          className="flex-1 bg-transparent text-[12.5px] text-text-primary placeholder:text-text-muted outline-none"
        />
      </div>

      <ul className="space-y-1.5 max-h-80 overflow-y-auto no-scrollbar pr-1" aria-label="Uploaded papers">
        {shown.map((doc) => {
          const position = selected.indexOf(doc._id);
          const isSelected = position >= 0;
          const blocked = disabled || (!isSelected && full);
          const note = STATUS_NOTE[doc.embeddingStatus];
          return (
            <li key={doc._id}>
              <button
                type="button"
                role="checkbox"
                aria-checked={isSelected}
                disabled={blocked}
                onClick={() => onToggle(doc._id)}
                className={`w-full flex items-center gap-3 p-2.5 rounded-lg border text-left transition-all ${
                  isSelected
                    ? "bg-accent-bg border-accent-primary"
                    : "bg-bg-elevated border-border-subtle hover:border-accent-primary/40"
                } ${blocked ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
              >
                <span
                  className={`w-6 h-6 rounded-md shrink-0 flex items-center justify-center text-[10.5px] font-bold border ${
                    isSelected ? "bg-accent-primary border-accent-primary text-white" : "border-border-default text-transparent"
                  }`}
                  aria-hidden="true"
                >
                  {isSelected ? `P${position + 1}` : <Check className="w-3 h-3" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-semibold text-text-primary truncate">{doc.originalName}</span>
                  <span className="block text-[10.5px] text-text-muted">
                    {doc.fileType.toUpperCase()} · {new Date(doc.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
                    {note && <span className="text-warning"> · {note}</span>}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        {shown.length === 0 && <li className="py-4 text-center text-[12px] text-text-muted">No paper matches “{filter.trim()}”.</li>}
      </ul>

      {truncated && <ListTruncatedNotice shown={documents.length} noun="papers" />}
    </div>
  );
};
