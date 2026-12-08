import React from "react";
import { CheckCircle2, Circle, Loader2, Recycle, TriangleAlert, XCircle } from "lucide-react";
import { describePaper, describeStage, type ReviewPaperView, type ReviewView } from "../../utils/review-stream";

interface ReviewProgressProps {
  view: ReviewView;
  running: boolean;
}

const PaperIcon: React.FC<{ paper: ReviewPaperView }> = ({ paper }) => {
  switch (paper.status) {
    case "reading":
      return <Loader2 className="w-4 h-4 animate-spin text-info" />;
    case "done":
      if (paper.cached) return <Recycle className="w-4 h-4 text-success" />;
      return paper.coverage === "partial" ? (
        <TriangleAlert className="w-4 h-4 text-warning" />
      ) : (
        <CheckCircle2 className="w-4 h-4 text-success" />
      );
    case "skipped":
      return <XCircle className="w-4 h-4 text-error" />;
    default:
      return <Circle className="w-4 h-4 text-text-muted" />;
  }
};

const STATUS_WORDS: Record<ReviewPaperView["status"], string> = {
  waiting: "waiting",
  reading: "reading",
  done: "ready",
  skipped: "skipped",
};

/** Each paper's state (reading part 2 of 4, ready, skipped …) and what the review is doing now. */
export const ReviewProgress: React.FC<ReviewProgressProps> = ({ view, running }) => (
  <div className="space-y-3">
    {running && (
      <p className="flex items-center gap-2 text-[13.5px] font-semibold text-text-primary" role="status" aria-live="polite">
        <span className="tag tag-blue">
          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
          Working
        </span>
        {describeStage(view)}
      </p>
    )}
    <ol className="divide-y divide-border-default" aria-label="Papers in this review">
      {view.papers.map((paper) => {
        const heading = paper.status === "done" && paper.title ? paper.title : paper.name || paper.documentId;
        const byline = [paper.authors.slice(0, 3).join(", ") + (paper.authors.length > 3 ? " et al." : ""), paper.year]
          .filter(Boolean)
          .join(" · ");
        return (
          <li key={paper.paperId} className="flex items-start gap-3 py-2.5">
            <span className="mt-0.5 shrink-0" aria-hidden="true">
              <PaperIcon paper={paper} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="text-[12px] font-bold text-text-muted shrink-0 tabular-nums">{paper.paperId}</span>
                <span className="font-read text-[15px] text-text-primary leading-snug truncate">{heading}</span>
                <span className="sr-only"> ({STATUS_WORDS[paper.status]})</span>
              </div>
              {byline && <p className="mt-0.5 text-[12px] text-text-secondary truncate">{byline}</p>}
              <p className={`mt-0.5 text-[12px] ${paper.status === "skipped" ? "text-error" : "text-text-muted"}`}>
                {describePaper(paper, view.backupLabel)}
                {paper.label && paper.status === "done" && <span> · cited as [{paper.label}]</span>}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  </div>
);
