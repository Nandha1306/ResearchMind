import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { AlertCircle, Check, Copy, Download, Info, Loader2, Printer, Save, TriangleAlert } from "lucide-react";
import { MathMarkdown } from "../ui/MathMarkdown";
import type { SaveState } from "../../hooks/useLiteratureReview";
import { downloadDocumentFile } from "../../utils/document-file";
import { citationNotes, reviewFileName, reviewNoteProblem, type ReviewView } from "../../utils/review-stream";

interface ReviewDocumentProps {
  view: ReviewView;
  save: SaveState;
  onSave: () => void;
}

/**
 * The review's own type on screen: the title (the Markdown's # heading) in
 * Literata like a paper's, section headings in condensed ink, the comparison
 * table in interface type. `!` because the .prose rules in index.css are
 * unlayered. The print copy keeps the print styles.
 */
const REPORT_TYPE = [
  "[&_h1]:font-read! [&_h1]:text-[clamp(26px,2.6vw,34px)]! [&_h1]:font-semibold! [&_h1]:[font-stretch:100%]! [&_h1]:leading-[1.15]! [&_h1]:tracking-[-0.01em] [&_h1]:max-w-[24ch] [&_h1]:mt-0! [&_h1]:mb-6!",
  "[&_h2]:text-[21px]! [&_h2]:mt-9! [&_h2]:mb-2.5!",
  "[&_p]:max-w-[68ch] [&_ul]:max-w-[68ch] [&_ol]:max-w-[68ch]",
  "[&_table]:font-sans [&_table]:text-[13.5px] [&_table]:leading-snug",
].join(" ");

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
      <div className="flex flex-wrap items-center justify-end gap-2" role="toolbar" aria-label="Review actions">
        {save.status === "saved" ? (
          <Link to="/dashboard/documents" className="btn-quiet btn-sm">
            <span className="tag tag-green">
              <Check className="w-3 h-3" aria-hidden="true" />
              Saved
            </span>
            as a note · open Documents
          </Link>
        ) : (
          <button
            type="button"
            onClick={onSave}
            disabled={save.status === "saving" || saveProblem !== null}
            title={saveProblem ?? "Save this review as a literature review note in this workspace"}
            className="btn-ink btn-sm"
          >
            {save.status === "saving" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            Save as note
          </button>
        )}
        <button type="button" onClick={exportPdf} className="btn-quiet btn-sm">
          <Printer className="w-3.5 h-3.5" aria-hidden="true" />
          Export PDF
        </button>
        <button type="button" onClick={() => void copyMarkdown()} className="btn-quiet btn-sm">
          {copied === "copied" ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
          {copied === "copied" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy Markdown"}
        </button>
        <button type="button" onClick={downloadMarkdown} className="btn-quiet btn-sm">
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          Download .md
        </button>
      </div>

      {save.status === "error" && (
        <p role="alert" className="flex items-start gap-2 text-[13.5px] text-error">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          {save.message}
        </p>
      )}
      {saveProblem && save.status !== "error" && <p className="text-[12px] text-text-muted text-right">{saveProblem}</p>}

      {/* A printed-looking report: Literata on a sheet, the title set like a paper's. */}
      <article aria-label={view.title} className="sheet px-7 sm:px-14 pt-11 pb-14">
        {(skipped.length > 0 || notes.length > 0) && (
          <div className="mb-8 px-4 py-3 rounded-[3px] bg-hl-pink/25 border-l-[3px] border-hl-pink space-y-1.5 text-[13.5px] text-text-secondary">
            <p className="flex items-center gap-2 font-semibold text-text-primary">
              <TriangleAlert className="w-4 h-4" aria-hidden="true" />
              Check before you use this review
            </p>
            <ul className="list-disc pl-5 space-y-1">
              {skipped.map((paper) => (
                <li key={paper.paperId}>
                  <strong className="text-text-primary">{paper.name || paper.paperId}</strong> was not included:{" "}
                  {paper.skipMessage || "it could not be read."}
                </li>
              ))}
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        )}

        <MathMarkdown content={view.markdown} math={false} className={`prose-read ${REPORT_TYPE}`} />

        <p className="mt-10 pt-4 border-t border-border-default flex items-start gap-2 text-[12px] text-text-muted">
          <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
          Written by AI from the papers' text. Citations, the comparison table and the references are built by the server
          from the papers; check claims against the papers before you rely on them.
        </p>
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
