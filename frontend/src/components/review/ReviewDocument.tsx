import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { AlertCircle, Check, Copy, Download, Info, Loader2, Printer, Save, TriangleAlert } from "lucide-react";
import { Button } from "../ui/button";
import { MathMarkdown } from "../ui/MathMarkdown";
import type { SaveState } from "../../hooks/useLiteratureReview";
import { downloadDocumentFile } from "../../utils/document-file";
import { citationNotes, reviewFileName, reviewNoteProblem, type ReviewView } from "../../utils/review-stream";

interface ReviewDocumentProps {
  view: ReviewView;
  save: SaveState;
  onSave: () => void;
}

/** html class that makes the print stylesheet show only the review (index.css). */
const PRINT_CLASS = "rm-print-review";

/**
 * A finished review: the server-built Markdown (plain, no LaTeX: see
 * plainMarkdownOptions), what the citation checks found, and the actions:
 * save as a note, copy or download the Markdown, export a PDF through the
 * browser's print dialog.
 */
export const ReviewDocument: React.FC<ReviewDocumentProps> = ({ view, save, onSave }) => {
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const cleanupPrintRef = useRef<(() => void) | null>(null);
  const notes = citationNotes(view.citationReport);
  const saveProblem = reviewNoteProblem(view.markdown);
  const skipped = view.papers.filter((paper) => paper.status === "skipped");

  // Leaving the page or opening another review ends print mode.
  useEffect(() => () => cleanupPrintRef.current?.(), []);
  useEffect(() => {
    if (copied === "idle") return;
    const timer = window.setTimeout(() => setCopied("idle"), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(view.markdown);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  };

  const downloadMarkdown = () =>
    void downloadDocumentFile(
      async () => new Blob([view.markdown], { type: "text/markdown;charset=utf-8" }),
      view.reviewId ?? "review",
      reviewFileName(view.title)
    );

  const exportPdf = () => {
    cleanupPrintRef.current?.();
    const root = document.documentElement;
    const previousTitle = document.title;
    const cleanup = () => {
      root.classList.remove(PRINT_CLASS);
      document.title = previousTitle;
      window.removeEventListener("afterprint", cleanup);
      cleanupPrintRef.current = null;
    };
    cleanupPrintRef.current = cleanup;
    root.classList.add(PRINT_CLASS);
    // The browser suggests the page title as the PDF's file name.
    document.title = view.title;
    window.addEventListener("afterprint", cleanup);
    window.print();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Review actions">
        {save.status === "saved" ? (
          <Link
            to="/dashboard/documents"
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-semibold text-success bg-success/10 border border-success/30"
          >
            <Check className="w-3.5 h-3.5" aria-hidden="true" />
            Saved as a note · open Documents
          </Link>
        ) : (
          <Button
            type="button"
            onClick={onSave}
            disabled={save.status === "saving" || saveProblem !== null}
            title={saveProblem ?? "Save this review as a literature review note in this workspace"}
            className="bg-accent-primary hover:bg-accent-hover disabled:bg-bg-elevated disabled:text-text-muted text-white text-[12px] h-8 px-3 rounded-lg font-semibold"
          >
            {save.status === "saving" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            Save as note
          </Button>
        )}
        <Button type="button" variant="outline" onClick={exportPdf} className="text-[12px] h-8 px-3 rounded-lg">
          <Printer className="w-3.5 h-3.5" aria-hidden="true" />
          Export PDF
        </Button>
        <Button type="button" variant="outline" onClick={() => void copyMarkdown()} className="text-[12px] h-8 px-3 rounded-lg">
          {copied === "copied" ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
          {copied === "copied" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy Markdown"}
        </Button>
        <Button type="button" variant="outline" onClick={downloadMarkdown} className="text-[12px] h-8 px-3 rounded-lg">
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          Download .md
        </Button>
      </div>

      {save.status === "error" && (
        <p role="alert" className="flex items-start gap-2 text-[12px] text-error">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          {save.message}
        </p>
      )}
      {saveProblem && save.status !== "error" && <p className="text-[11.5px] text-text-muted">{saveProblem}</p>}

      {(skipped.length > 0 || notes.length > 0) && (
        <div className="p-3.5 rounded-lg bg-warning/10 border border-warning/30 space-y-1.5 text-[12px] text-text-secondary">
          <p className="flex items-center gap-2 font-semibold text-text-primary">
            <TriangleAlert className="w-4 h-4 text-warning" aria-hidden="true" />
            Check before you use this review
          </p>
          <ul className="list-disc pl-5 space-y-1">
            {skipped.map((paper) => (
              <li key={paper.paperId}>
                <strong>{paper.name || paper.paperId}</strong> was not included: {paper.skipMessage || "it could not be read."}
              </li>
            ))}
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      <p className="flex items-start gap-2 text-[11.5px] text-text-muted">
        <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
        Written by AI from the papers' text. Citations, the comparison table and the references are built by the server
        from the papers; check claims against the papers before you rely on them.
      </p>

      <article aria-label={view.title} className="border-t border-border-subtle pt-4">
        <MathMarkdown content={view.markdown} math={false} className="text-[13.5px]" />
      </article>

      {createPortal(
        <div className="review-print-root">
          <MathMarkdown content={view.markdown} math={false} className="text-[11pt]" />
        </div>,
        document.body
      )}
    </div>
  );
};
