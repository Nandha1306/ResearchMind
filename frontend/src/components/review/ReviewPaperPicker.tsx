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
        <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
        <span className="text-[13.5px]">Loading your papers…</span>
      </div>
    );
  }
  if (error) {
    return <p className="py-6 text-center text-[13.5px] text-error">Your documents could not be loaded. Please refresh the page.</p>;
  }
  if (documents.length === 0) {
    return (
      <div className="py-8 text-center space-y-2">
        <FileText className="w-6 h-6 mx-auto text-text-muted" aria-hidden="true" />
        <p className="font-read text-[15px] text-text-secondary">There are no uploaded papers in this workspace yet.</p>
        <Link to="/dashboard/documents" className="link-ink text-[13.5px]">
          Upload PDF or DOCX papers
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
        <label htmlFor="review-paper-filter" className="sr-only">
          Filter papers by name
        </label>
        <input
          id="review-paper-filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter papers by name"
          className="input-paper h-10 pl-9 pr-3 text-[13.5px]"
        />
      </div>

      <ul className="max-h-96 overflow-y-auto no-scrollbar divide-y divide-border-default" aria-label="Uploaded papers">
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
                className={`w-full flex items-start gap-3 py-3 px-1 text-left transition-colors rounded-[3px] ${
                  blocked ? "opacity-50 cursor-not-allowed" : "cursor-pointer hover:bg-text-primary/[0.04]"
                }`}
              >
                <span
                  className={`mt-0.5 w-[22px] h-[22px] rounded-[4px] shrink-0 grid place-items-center text-[10.5px] font-bold border-[1.5px] tabular-nums ${
                    isSelected ? "bg-accent-primary border-accent-primary text-on-accent" : "border-border-strong text-transparent"
                  }`}
                  aria-hidden="true"
                >
                  {isSelected ? `P${position + 1}` : <Check className="w-3 h-3" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-read text-[15px] leading-snug text-text-primary break-words">{doc.originalName}</span>
                  <span className="block mt-0.5 text-[12px] text-text-muted">
                    {doc.fileType.toUpperCase()} · {new Date(doc.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
                    {note && <span className="text-warning"> · {note}</span>}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        {shown.length === 0 && <li className="py-4 text-center text-[13.5px] text-text-muted">No paper matches “{filter.trim()}”.</li>}
      </ul>

      {truncated && <ListTruncatedNotice shown={documents.length} noun="papers" />}
    </div>
  );
};
