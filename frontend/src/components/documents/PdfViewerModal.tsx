import React, { useState, useEffect, useCallback } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import type { DocumentItem } from "../../types/document.types";
import { useDocumentFileUrl } from "../../hooks/useDocumentFile";
import {
  X,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Loader2,
  AlertCircle,
  Download,
} from "lucide-react";
import { FileTypeGlyph } from "./DocumentCard";
// ISS-050: the pdf.js worker is bundled and served from this origin. Vite
// aliases pdfjs-dist to react-pdf's own copy (vite.config.ts), so the worker
// version always equals the API version react-pdf uses.
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfViewerModalProps {
  document: DocumentItem;
  onClose: () => void;
}

export const PdfViewerModal: React.FC<PdfViewerModalProps> = ({
  document: doc,
  onClose,
}) => {
  const [numPages, setNumPages] = useState<number | null>(null);
  const [pageNumber, setPageNumber] = useState<number>(1);
  const [scale, setScale] = useState<number>(1.0);
  const [hasError, setHasError] = useState<boolean>(false);
  // The file is fetched through the authenticated API (no storage URL ever
  // reaches the browser) and shown from an object URL revoked on unmount.
  const { url: fileUrl, error: fileError, isLoading: fileLoading } = useDocumentFileUrl(doc._id);
  const showError = hasError || Boolean(fileError) || (!fileLoading && !fileUrl);
  // Word files cannot be shown by pdf.js: they get a download instead of a preview.
  const isPdf = doc.fileType === "pdf";

  const onDocumentLoadSuccess = ({ numPages }: { numPages: number }) => {
    setNumPages(numPages);
    setPageNumber(1);
    setHasError(false);
  };

  const onDocumentLoadError = (error: Error) => {
    console.error("PDF.js load error:", error);
    setHasError(true);
  };

  const handlePrevPage = useCallback(() => {
    setPageNumber((prev) => Math.max(prev - 1, 1));
  }, []);

  const handleNextPage = useCallback(() => {
    if (numPages) {
      setPageNumber((prev) => Math.min(prev + 1, numPages));
    }
  }, [numPages]);

  const handleZoomIn = () => {
    setScale((prev) => Math.min(prev + 0.2, 2.5));
  };

  const handleZoomOut = () => {
    setScale((prev) => Math.max(prev - 0.2, 0.5));
  };

  // Keyboard navigation & Escape key handler
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "ArrowLeft") {
        handlePrevPage();
      } else if (e.key === "ArrowRight") {
        handleNextPage();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, handlePrevPage, handleNextPage]);

  // Toolbar buttons on the sheet-coloured bars.
  const barButton =
    "w-9 h-9 grid place-items-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer";

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-scrim backdrop-blur-sm text-text-primary animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-label={`${isPdf ? "PDF viewer" : "Document"} - ${doc.originalName}`}
    >
      {/* Top Header Bar */}
      <div className="h-16 px-4 sm:px-6 bg-bg-surface border-b border-border-default flex items-center justify-between shrink-0 shadow-sheet">
        <div className="flex items-center gap-3 min-w-0 pr-4">
          <FileTypeGlyph fileType={doc.fileType} />
          <div className="min-w-0">
            <h2 className="font-display-section text-[18px] leading-tight text-text-primary truncate" title={doc.originalName}>
              {doc.originalName}
            </h2>
            <span className="text-[12px] text-text-muted">
              {isPdf ? "PDF document" : doc.fileType === "docx" ? "Word document" : `${doc.fileType.toUpperCase()} document`}
            </span>
          </div>
        </div>

        {/* Header Controls */}
        <div className="flex items-center gap-2">
          <button
            onClick={onClose}
            aria-label="Close PDF viewer"
            className={barButton}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Viewer Area: pages lie on the dimmed desk */}
      <div className="flex-1 overflow-auto p-4 sm:p-8 flex items-center justify-center relative">
        {!isPdf ? (
          <div className="sheet p-8 max-w-md text-center space-y-4">
            <div className="flex justify-center">
              <FileTypeGlyph fileType={doc.fileType} />
            </div>
            <div>
              <h3 className="section-title">No preview for Word documents yet</h3>
              <p className="text-[13.5px] text-text-secondary mt-1.5">
                Its text is indexed, so AI search and answers already use it. Download the file to read it.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2.5">
              {fileUrl && !fileError ? (
                <a
                  href={fileUrl}
                  download={doc.originalName}
                  className="btn-ink"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  Download
                </a>
              ) : fileError ? (
                <span className="text-[13.5px] text-error">The file could not be loaded.</span>
              ) : (
                <span className="text-[13.5px] text-text-muted inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Preparing the download…
                </span>
              )}
              <button
                onClick={onClose}
                className="btn-quiet"
              >
                Close
              </button>
            </div>
          </div>
        ) : showError ? (
          <div role="alert" className="sheet p-8 max-w-md text-center space-y-4">
            <AlertCircle className="w-8 h-8 text-error mx-auto" aria-hidden="true" />
            <div>
              <h3 className="section-title">Unable to load PDF</h3>
              <p className="text-[13.5px] text-text-secondary mt-1.5">
                Something went wrong while loading this document.
              </p>
            </div>
            <button
              onClick={onClose}
              className="btn-quiet"
            >
              Close
            </button>
          </div>
        ) : fileLoading || !fileUrl ? (
          <div className="sheet px-6 py-5 flex flex-col items-center gap-3 text-text-secondary">
            <Loader2 className="w-6 h-6 animate-spin" />
            <span className="text-[13.5px] font-medium">Loading document...</span>
          </div>
        ) : (
          <Document
            file={fileUrl}
            onLoadSuccess={onDocumentLoadSuccess}
            onLoadError={onDocumentLoadError}
            loading={
              <div className="sheet px-6 py-5 flex flex-col items-center gap-3 text-text-secondary">
                <Loader2 className="w-6 h-6 animate-spin" />
                <span className="text-[13.5px] font-medium">Loading document...</span>
              </div>
            }
            className="flex flex-col items-center justify-center"
          >
            <Page
              pageNumber={pageNumber}
              scale={scale}
              renderAnnotationLayer={false}
              renderTextLayer={false}
              className="shadow-sheet rounded-[3px] overflow-hidden border border-border-default"
            />
          </Document>
        )}
      </div>

      {/* Bottom Controls / Toolbar Bar */}
      {isPdf && !showError && (
        <div className="h-14 px-4 bg-bg-surface border-t border-border-default flex items-center justify-between shrink-0 text-[13.5px] text-text-primary">
          {/* Zoom Controls */}
          <div className="flex items-center gap-1">
            <button
              onClick={handleZoomOut}
              disabled={scale <= 0.5}
              aria-label="Zoom out"
              className={barButton}
              title="Zoom out"
            >
              <ZoomOut className="w-4 h-4" />
            </button>

            <span className="w-14 text-center font-semibold text-[12px] text-text-secondary tabular-nums">
              {Math.round(scale * 100)}%
            </span>

            <button
              onClick={handleZoomIn}
              disabled={scale >= 2.5}
              aria-label="Zoom in"
              className={barButton}
              title="Zoom in"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
          </div>

          {/* Page Navigation Controls */}
          <div className="flex items-center gap-1">
            <button
              onClick={handlePrevPage}
              disabled={pageNumber <= 1}
              aria-label="Previous page"
              className={barButton}
              title="Previous page (Left Arrow)"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <span className="text-[13.5px] text-text-primary px-2 font-semibold tabular-nums">
              Page {pageNumber} of {numPages || "..."}
            </span>

            <button
              onClick={handleNextPage}
              disabled={!numPages || pageNumber >= numPages}
              aria-label="Next page"
              className={barButton}
              title="Next page (Right Arrow)"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
