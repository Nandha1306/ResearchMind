import React, { Suspense, lazy, useState, useMemo } from "react";
import { useWorkspaceStore } from "../store/workspace.store";
import { useIsWorkspaceOwner } from "../hooks/useWorkspaceRole";
import { useWorkspaceDocuments, useUploadDocument, useDeleteDocument, useReindexDocument, useCreateNote } from "../hooks/useDocuments";
import { CreateNoteModal } from "../components/documents/CreateNoteModal";
import { DocumentToolbar } from "../components/documents/DocumentToolbar";
import type { FilterOption } from "../components/documents/DocumentToolbar";
import { DocumentGrid } from "../components/documents/DocumentGrid";
import { DocumentSkeleton } from "../components/documents/DocumentSkeleton";
import { DocumentEmptyState } from "../components/documents/DocumentEmptyState";
import { DocumentErrorState } from "../components/documents/DocumentErrorState";
import { UploadDocumentModal } from "../components/documents/UploadDocumentModal";
import type { DocumentItem } from "../types/document.types";
import { Plus, AlertCircle, X, NotebookPen } from "lucide-react";
import { ListTruncatedNotice } from "../components/ui/ListTruncatedNotice";
import { ViewerErrorBoundary } from "../components/documents/ViewerErrorBoundary";

// ARC-011: react-pdf and pdf.js load only when a PDF is opened.
const PdfViewerModal = lazy(() =>
  import("../components/documents/PdfViewerModal").then((m) => ({ default: m.PdfViewerModal }))
);
// Phase 5: the note viewer (Markdown + KaTeX) also loads only when a note is opened.
const NoteViewerModal = lazy(() =>
  import("../components/documents/NoteViewerModal").then((m) => ({ default: m.NoteViewerModal }))
);

export const DocumentsPage: React.FC = () => {
  const { currentWorkspace } = useWorkspaceStore();
  const workspaceId = currentWorkspace?._id;
  const isOwner = useIsWorkspaceOwner();

  const { data: documents = [], truncated, isLoading, isError, error, refetch } = useWorkspaceDocuments(workspaceId);
  const uploadMutation = useUploadDocument(workspaceId);
  const deleteMutation = useDeleteDocument(workspaceId);
  const reindexMutation = useReindexDocument(workspaceId);
  const createNoteMutation = useCreateNote(workspaceId);

  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<FilterOption>("all");
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [selectedDocument, setSelectedDocument] = useState<DocumentItem | null>(null);
  const [isNoteModalOpen, setIsNoteModalOpen] = useState(false);

  /*
   * Delete / re-index feedback (P1-A22): a document with a request in flight
   * is busy (its buttons are disabled, so a double click sends one request),
   * and a failure is shown with the server's reason instead of being dropped.
   */
  const [busyDocumentIds, setBusyDocumentIds] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  const runDocumentAction = async (
    doc: DocumentItem,
    mutation: typeof deleteMutation | typeof reindexMutation,
    verb: "delete" | "re-index"
  ) => {
    if (busyDocumentIds.includes(doc._id)) return;
    setActionError(null);
    setBusyDocumentIds((prev) => [...prev, doc._id]);
    // mutateAsync per call: per-call `mutate` callbacks only fire for the most
    // recent call, which would leave an earlier document stuck as busy.
    try {
      await mutation.mutateAsync(doc._id);
    } catch (err) {
      const serverMessage = (err as { response?: { data?: { message?: string } } })
        .response?.data?.message;
      setActionError(
        `Could not ${verb} "${doc.originalName}": ${
          serverMessage || (err as Error)?.message || "Please try again."
        }`
      );
    } finally {
      setBusyDocumentIds((prev) => prev.filter((id) => id !== doc._id));
    }
  };

  // Client-side local search & filter algorithm
  const filteredDocuments = useMemo(() => {
    return documents.filter((doc) => {
      // 1. Search Query Filter (Case-insensitive matching on originalName)
      const matchesSearch = doc.originalName
        .toLowerCase()
        .includes(searchQuery.toLowerCase().trim());

      // 2. Category / Status Filter
      if (activeFilter === "all") return matchesSearch;
      if (activeFilter === "pdf" || activeFilter === "docx" || activeFilter === "note") {
        return matchesSearch && doc.fileType === activeFilter;
      }
      return matchesSearch && doc.embeddingStatus === activeFilter;
    });
  }, [documents, searchQuery, activeFilter]);

  // How many loaded documents each filter chip would show.
  const filterCounts = useMemo(() => {
    const counts: Partial<Record<FilterOption, number>> = { all: documents.length };
    for (const doc of documents) {
      counts[doc.fileType] = (counts[doc.fileType] ?? 0) + 1;
      counts[doc.embeddingStatus] = (counts[doc.embeddingStatus] ?? 0) + 1;
    }
    for (const key of ["pdf", "docx", "note", "pending", "indexing", "indexed", "failed"] as const) {
      counts[key] = counts[key] ?? 0;
    }
    return counts;
  }, [documents]);

  const handleUploadSubmit = async (file: File) => {
    await uploadMutation.mutateAsync(file);
  };

  return (
    <div className="px-6 md:px-9 pt-10 pb-20 max-w-[1320px] w-full">
      {/* 1. Header Section */}
      <header className="flex items-end justify-between gap-6 flex-wrap mb-8">
        <div>
          <h1 className="page-title">Documents</h1>
          <p className="page-lede mt-3">
            Papers, reports and notes the whole team can search. Answers in this workspace are drawn from what's here.
          </p>
        </div>

        {/* Header Action Buttons */}
        <div className="flex items-center gap-2.5">
          <button type="button" onClick={() => setIsNoteModalOpen(true)} className="btn-quiet">
            <NotebookPen className="w-4 h-4" />
            <span>New note</span>
          </button>
          <button type="button" onClick={() => setIsUploadModalOpen(true)} className="btn-ink">
            <Plus className="w-4 h-4" />
            <span>Upload document</span>
          </button>
        </div>
      </header>

      {/* 2. Main Content Body */}
      {isLoading ? (
        <DocumentSkeleton count={8} />
      ) : isError ? (
        <DocumentErrorState
          message={error?.message || "Could not fetch documents for this workspace."}
          onRetry={refetch}
        />
      ) : documents.length === 0 ? (
        <DocumentEmptyState
          onUploadClick={() => setIsUploadModalOpen(true)}
          onNoteClick={() => setIsNoteModalOpen(true)}
        />
      ) : (
        <div className="space-y-5">
          {/* Toolbar Search & Filter Controls */}
          <DocumentToolbar
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            activeFilter={activeFilter}
            onFilterChange={setActiveFilter}
            totalCount={documents.length}
            filteredCount={filteredDocuments.length}
            filterCounts={filterCounts}
          />

          {truncated && <ListTruncatedNotice shown={documents.length} noun="documents" />}

          {actionError && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-lg bg-error/10 border border-error/30 text-[13.5px] text-error flex items-center gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span className="flex-1">{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="w-7 h-7 grid place-items-center rounded-lg hover:bg-error/10 cursor-pointer"
                aria-label="Dismiss"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Document Grid or No Results Message */}
          {filteredDocuments.length > 0 ? (
            <DocumentGrid
              documents={filteredDocuments}
              onSelectDocument={(doc) => setSelectedDocument(doc)}
              // Owner only (SEC-010): members get no delete control.
              onDeleteDocument={
                isOwner ? (doc) => void runDocumentAction(doc, deleteMutation, "delete") : undefined
              }
              onReindexDocument={(doc) => void runDocumentAction(doc, reindexMutation, "re-index")}
              busyDocumentIds={busyDocumentIds}
            />
          ) : (
            <div className="py-12 border-y border-border-default text-center space-y-2">
              <h3 className="font-display-section text-[19px] text-text-primary">No matching documents</h3>
              <p className="text-[13.5px] text-text-secondary">
                Try another search or filter.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setActiveFilter("all");
                }}
                className="link-ink text-[13.5px] pt-1"
              >
                Reset search and filters
              </button>
            </div>
          )}
        </div>
      )}

      {/* 3. Upload Modal Dialog */}
      <UploadDocumentModal
        isOpen={isUploadModalOpen}
        onClose={() => setIsUploadModalOpen(false)}
        onUpload={handleUploadSubmit}
        isUploading={uploadMutation.isPending}
      />

      {/* 4. Create Note Modal (Phase 5) */}
      <CreateNoteModal
        isOpen={isNoteModalOpen}
        onClose={() => setIsNoteModalOpen(false)}
        onCreate={async (note) => {
          await createNoteMutation.mutateAsync(note);
        }}
        isSaving={createNoteMutation.isPending}
      />

      {/* 5. In-App Viewers: PDF, or a note */}
      {selectedDocument && (
        <ViewerErrorBoundary
          key={selectedDocument._id}
          name={selectedDocument.originalName}
          onClose={() => setSelectedDocument(null)}
        >
          <Suspense fallback={null}>
            {selectedDocument.fileType === "note" ? (
              <NoteViewerModal document={selectedDocument} onClose={() => setSelectedDocument(null)} />
            ) : (
              <PdfViewerModal document={selectedDocument} onClose={() => setSelectedDocument(null)} />
            )}
          </Suspense>
        </ViewerErrorBoundary>
      )}
    </div>
  );
};
