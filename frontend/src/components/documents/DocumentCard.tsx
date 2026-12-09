import React from "react";
import type { DocumentFileType, DocumentItem } from "../../types/document.types";
import { DocumentStatusBadge } from "./DocumentStatusBadge";
import { formatFileSize, formatDocumentDate } from "../../utils/fileUtils";
import { downloadDocumentFile } from "../../utils/document-file";
import { documentApi } from "../../api/document.api";
import { canRetryDocument, failureReasonForDisplay } from "../../utils/document-status";
import { useWorkspaceStore } from "../../store/workspace.store";
import { useWorkspaceMembers } from "../../hooks/useWorkspaceMembers";
import { describeMember } from "../../utils/members";
import { Trash2, RefreshCw } from "lucide-react";
import { NOTE_TYPE_LABELS } from "../../lib/validations/note.schema";

/**
 * A small sheet of paper with a folded corner, labelled with the file type:
 * PDF in the margin's red, Word in info blue, a note on ruled paper.
 */
export const FileTypeGlyph: React.FC<{ fileType: DocumentFileType }> = ({ fileType }) => {
  const label = fileType === "note" ? "NOTE" : fileType === "docx" ? "DOCX" : "PDF";
  const tone =
    fileType === "pdf"
      ? "text-margin bg-bg-surface"
      : fileType === "docx"
      ? "text-info bg-bg-surface"
      : "text-text-primary bg-[repeating-linear-gradient(var(--bg-surface)_0_6px,var(--border-default)_6px_7px)]";
  return (
    <span
      aria-hidden="true"
      className={`relative w-[30px] h-[38px] shrink-0 border border-border-strong rounded-[2px] flex items-end justify-center pb-1 text-[9px] font-extrabold tracking-[0.04em] leading-none select-none ${tone}`}
    >
      <span className="absolute -top-px -right-px w-[9px] h-[9px] bg-[linear-gradient(225deg,var(--bg-base)_50%,var(--border-strong)_50%)]" />
      {label}
    </span>
  );
};

/** Column layout shared by the list header and each row. */
const DOCUMENT_ROW_GRID =
  "grid grid-cols-[minmax(0,1fr)_auto_auto] md:grid-cols-[minmax(0,1fr)_150px_120px_96px_36px] gap-x-4";

/** Column headings over the document rows (visual only: each row names its own parts). */
export const DocumentListHeader: React.FC = () => (
  <div
    aria-hidden="true"
    className={`${DOCUMENT_ROW_GRID} px-2.5 pb-2 border-b-[1.5px] border-text-primary text-[12px] font-semibold text-text-muted select-none`}
  >
    <span>Title</span>
    <span className="text-right md:text-left">Status</span>
    <span className="hidden md:block">Added by</span>
    <span className="hidden md:block">Added</span>
    <span />
  </div>
);

interface DocumentCardProps {
  document: DocumentItem;
  onSelect?: (document: DocumentItem) => void;
  onDelete?: (document: DocumentItem) => void;
  onReindex?: (document: DocumentItem) => void;
  /** A delete or re-index request for this document is in progress. */
  isBusy?: boolean;
}

export const DocumentCard: React.FC<DocumentCardProps> = ({
  document,
  onSelect,
  onDelete,
  onReindex,
  isBusy = false,
}) => {
  const isPdf = document.fileType === "pdf";
  // Phase 5: a note has no file; it opens in the in-app note viewer.
  const isNote = document.fileType === "note";
  const typeLabel = isNote
    ? NOTE_TYPE_LABELS[document.noteType ?? "note"] ?? "Note"
    : document.fileType === "docx"
    ? "Word document"
    : `${document.fileType.toUpperCase()} document`;
  const showRetry = Boolean(onReindex) && canRetryDocument(document);

  // Who added it: names come from the shared, cached member list.
  const workspaceId = useWorkspaceStore((state) => state.currentWorkspace?._id);
  const membersQuery = useWorkspaceMembers(workspaceId);
  const addedBy = describeMember(membersQuery.isError ? null : membersQuery.data, document.uploadedBy);

  // The card used to be an `<a href={cloudinaryUrl}>` (PDF: same tab, DOCX: new
  // tab). It became a `<div>` so it can contain the Delete/Retry buttons, which
  // dropped the non-PDF navigation and keyboard access. This restores both.
  // Files are private (SEC-005): PDFs open in the in-app viewer, other files
  // are fetched through the authenticated API and saved; no storage URL is
  // ever exposed to the browser.
  const openDocument = () => {
    if ((isPdf || isNote) && onSelect) {
      onSelect(document);
      return;
    }
    if (document.hasFile === false) return;
    void downloadDocumentFile(documentApi.getDocumentFile, document._id, document.originalName).catch(() => {
      window.alert(`Could not download "${document.originalName}". Please try again.`);
    });
  };

  const handleClick = () => {
    openDocument();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Ignore keys pressed on the nested Delete/Retry buttons.
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      openDocument();
    }
  };

  const handleDelete = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isBusy) return;
    if (onDelete && window.confirm(`Are you sure you want to delete "${document.originalName}"?`)) {
      onDelete(document);
    }
  };

  const handleReindex = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (onReindex && !isBusy) {
      onReindex(document);
    }
  };

  return (
    <div
      role="link"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={`${DOCUMENT_ROW_GRID} items-center px-2.5 py-3 border-b border-border-default hover:bg-bg-surface transition-colors group cursor-pointer select-none text-left text-inherit ${
        isBusy ? "opacity-60" : ""
      }`}
      title={
        isPdf || isNote
          ? `View ${document.originalName} in-app`
          : `Download ${document.originalName}`
      }
    >
      {/* Title: the file-type glyph, the name in reading type, then what it is */}
      <div className="flex items-center gap-3 min-w-0">
        <FileTypeGlyph fileType={document.fileType} />
        <div className="min-w-0">
          <h3
            className="font-read text-[15.5px] font-medium leading-snug text-text-primary line-clamp-2 break-words"
            title={document.originalName}
          >
            {document.originalName}
          </h3>
          <p className="text-[12px] text-text-muted mt-0.5">
            {typeLabel} · {formatFileSize(document.fileSize)}
            <span className="md:hidden"> · {formatDocumentDate(document.createdAt)}</span>
          </p>
          {document.embeddingStatus === "failed" && (
            <p className="text-[12px] text-error mt-0.5 line-clamp-2">
              {failureReasonForDisplay(document.embeddingError)}
            </p>
          )}
        </div>
      </div>

      {/* Status, with a retry for a failed or stalled document */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 justify-end md:justify-start">
        <DocumentStatusBadge status={document.embeddingStatus} />
        {showRetry && (
          <button
            type="button"
            onClick={handleReindex}
            disabled={isBusy}
            className="inline-flex items-center gap-1 text-[12px] font-semibold text-text-primary underline decoration-border-strong underline-offset-[3px] hover:decoration-text-primary cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            title={
              document.embeddingStatus === "failed"
                ? "Retry embedding indexing"
                : "Processing appears stalled. Retry embedding indexing"
            }
          >
            <RefreshCw className="w-3 h-3" aria-hidden="true" />
            <span>Retry</span>
          </button>
        )}
      </div>

      {/* Added by */}
      <div className="hidden md:block text-[13.5px] text-text-secondary truncate" title={addedBy?.label}>
        {addedBy?.label ?? ""}
      </div>

      {/* Added */}
      <div className="hidden md:block text-[13.5px] text-text-secondary whitespace-nowrap" title={isNote ? "Created" : "Upload date"}>
        {formatDocumentDate(document.createdAt)}
      </div>

      {/* Owner-only delete */}
      <div className="flex justify-end">
        {onDelete && (
          <button
            type="button"
            onClick={handleDelete}
            disabled={isBusy}
            className="w-8 h-8 grid place-items-center rounded-lg text-text-muted opacity-70 group-hover:opacity-100 hover:text-error hover:bg-error/10 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            title={isBusy ? "Request in progress" : "Delete document"}
            aria-label={`Delete ${document.originalName}`}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
};
