import React, { useMemo, useState } from "react";
import { AlertCircle, Loader2, Play, RotateCcw, Square } from "lucide-react";
import { useWorkspaceStore } from "../store/workspace.store";
import { useWorkspaceDocuments } from "../hooks/useDocuments";
import { useLiteratureReview } from "../hooks/useLiteratureReview";
import { MathMarkdown } from "../components/ui/MathMarkdown";
import { ReviewPaperPicker } from "../components/review/ReviewPaperPicker";
import { ReviewProgress } from "../components/review/ReviewProgress";
import { ReviewDocument } from "../components/review/ReviewDocument";
import { ReviewHistory } from "../components/review/ReviewHistory";
import {
  MAX_REVIEW_FOCUS_LENGTH,
  MAX_REVIEW_PAPERS,
  MIN_REVIEW_PAPERS,
  reviewFocusProblem,
  reviewSelectionProblem,
} from "../lib/validations/review.schema";
import { liveMarkdown, reviewableDocuments, toggleSelection } from "../utils/review-stream";

/**
 * Literature Review (Phase 6, PR 2). The user picks 2..8 uploaded papers and
 * an optional focus; ai-service reads each paper in full, groups the papers
 * into themes, writes a section per theme and the frame around them, and
 * builds the citations, comparison table and references itself
 * (docs/reference/api.md §5c). Sections appear here as they are written; the
 * review keeps running while the user is on another page
 * (store/review-run.store.ts).
 */
export const LiteratureReviewPage: React.FC = () => {
  const { currentWorkspace } = useWorkspaceStore();
  const workspaceId = currentWorkspace?._id;
  const documentsQuery = useWorkspaceDocuments(workspaceId);
  const papers = useMemo(() => reviewableDocuments(documentsQuery.data), [documentsQuery.data]);
  const documentNames = useMemo(
    () => Object.fromEntries((documentsQuery.data ?? []).map((doc) => [doc._id, doc.originalName])),
    [documentsQuery.data]
  );
  const review = useLiteratureReview({ workspaceId, documentNames });
  const { view, isRunning } = review;

  const [selected, setSelected] = useState<string[]>([]);
  const [focus, setFocus] = useState("");
  // "These papers are public": lets the backup AI provider read them if the main one is busy. Off by default.
  const [allowBackup, setAllowBackup] = useState(false);
  // Papers deleted since they were selected drop out of the selection.
  const liveSelection = useMemo(() => selected.filter((id) => papers.some((doc) => doc._id === id)), [selected, papers]);
  const selectionProblem = reviewSelectionProblem(liveSelection);
  const focusProblem = reviewFocusProblem(focus);

  const start = (event?: React.FormEvent) => {
    event?.preventDefault();
    if (isRunning || selectionProblem || focusProblem) return;
    void review.run(
      liveSelection.map((id) => ({ documentId: id, name: documentNames[id] ?? "" })),
      focus,
      allowBackup
    );
  };

  const running = isRunning && view !== null && !view.finished;
  const live = view && !view.finished ? liveMarkdown(view) : "";

  const papersRead = view ? view.papers.filter((p) => p.status === "done").length : 0;

  return (
    <div className="px-6 md:px-9 pt-10 pb-20 max-w-[1320px] w-full">
      <header className="flex items-end justify-between gap-6 flex-wrap mb-9 print:hidden">
        <div>
          <h1 className="page-title">Literature review</h1>
          <p className="page-lede mt-3">
            Pick {MIN_REVIEW_PAPERS} to {MAX_REVIEW_PAPERS} papers from {currentWorkspace?.name || "this workspace"}. Each
            one is read in full, grouped into themes and written up with checked citations, a comparison table and
            references.
          </p>
        </div>
        {view && (
          <button type="button" onClick={review.clear} disabled={running} className="btn-ink">
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
            New review
          </button>
        )}
      </header>

      {/* A review reads best wide: its list of reviews moves below it unless the screen is very wide. */}
      <div
        className={`grid grid-cols-1 gap-10 items-start ${
          view ? "2xl:grid-cols-[minmax(0,1fr)_280px]" : "lg:grid-cols-[minmax(0,1fr)_280px]"
        }`}
      >
        <div className="min-w-0 space-y-7">
          {!view && (
            <form onSubmit={start} className="sheet px-6 pt-5 pb-5">
              <div className="flex items-baseline justify-between gap-3 flex-wrap">
                <h2 className="section-title">Papers to review</h2>
                <span className="text-[13.5px] text-text-muted" aria-live="polite">
                  {liveSelection.length} of {MAX_REVIEW_PAPERS} selected
                </span>
              </div>
              <div className="mt-4">
                <ReviewPaperPicker
                  documents={papers}
                  loading={documentsQuery.isLoading}
                  error={documentsQuery.error}
                  truncated={documentsQuery.truncated}
                  selected={liveSelection}
                  max={MAX_REVIEW_PAPERS}
                  disabled={isRunning}
                  onToggle={(id) => setSelected((current) => toggleSelection(current.filter((x) => liveSelection.includes(x)), id, MAX_REVIEW_PAPERS))}
                />
              </div>

              <div className="mt-6">
                <label htmlFor="review-focus" className="label-paper">
                  Focus <span className="font-normal text-text-muted">(optional)</span>
                </label>
                <input
                  id="review-focus"
                  value={focus}
                  onChange={(e) => setFocus(e.target.value)}
                  maxLength={MAX_REVIEW_FOCUS_LENGTH}
                  placeholder="e.g. evaluation methods for retrieval-augmented generation"
                  aria-invalid={focusProblem ? true : undefined}
                  aria-describedby="review-focus-help"
                  className="input-paper mt-1.5 h-10 px-3"
                />
                <p id="review-focus-help" className={`mt-1.5 text-[12px] ${focusProblem ? "text-error" : "text-text-muted"}`}>
                  {focusProblem ?? `The angle the review should take; it also becomes the title. ${focus.length}/${MAX_REVIEW_FOCUS_LENGTH}`}
                </p>
              </div>

              {review.backupProvider && (
                <div className="mt-5 flex items-start gap-3 p-3.5 rounded-[3px] bg-bg-elevated border border-border-default">
                  <input
                    id="review-allow-backup"
                    type="checkbox"
                    checked={allowBackup}
                    onChange={(e) => setAllowBackup(e.target.checked)}
                    aria-describedby="review-allow-backup-help"
                    className="mt-0.5 w-4 h-4 accent-[var(--color-accent-primary)] cursor-pointer shrink-0"
                  />
                  <div className="space-y-1">
                    <label htmlFor="review-allow-backup" className="label-paper cursor-pointer">
                      These papers are public. If the main AI is busy, {review.backupProvider.label} may read them.
                    </label>
                    <p id="review-allow-backup-help" className="text-[12px] text-text-muted">
                      Makes long reviews much faster. {review.backupProvider.label} may use this text to improve its
                      products: leave it unticked for private or unpublished work.
                    </p>
                  </div>
                </div>
              )}

              <div className="mt-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-4 border-t border-border-default">
                <p className="text-[12px] text-text-muted">
                  {selectionProblem && liveSelection.length > 0
                    ? selectionProblem
                    : "Long papers take a few minutes: each one is read in parts. Up to 5 reviews per hour."}
                </p>
                <button
                  type="submit"
                  disabled={Boolean(selectionProblem || focusProblem) || !workspaceId}
                  className="btn-ink shrink-0"
                >
                  <Play className="w-4 h-4" aria-hidden="true" />
                  Write review
                </button>
              </div>
            </form>
          )}

          {review.openError && (
            <div role="alert" className="p-4 rounded-[3px] bg-error/10 border-l-[3px] border-error flex items-start gap-2.5 text-text-secondary text-[13.5px]">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-error" aria-hidden="true" />
              <p>{review.openError}</p>
            </div>
          )}

          {view && (
            <section aria-labelledby="review-heading" aria-busy={running} className="space-y-6">
              <div className="sheet px-6 py-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h2 id="review-heading" className="font-display-section text-[24px] leading-[1.15] text-text-primary break-words">
                      {view.title}
                    </h2>
                    {view.createdAt && (
                      <p className="mt-1 text-[13.5px] text-text-muted">
                        {new Date(view.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                      </p>
                    )}
                  </div>
                  {running ? (
                    <button type="button" onClick={review.stop} className="btn-danger btn-sm shrink-0">
                      <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                      Stop
                    </button>
                  ) : (
                    view.status && (
                      <span className={`shrink-0 ${view.status === "completed" ? "tag tag-green" : "tag tag-red"}`}>
                        {view.status === "completed" ? "Completed" : "Failed"}
                      </span>
                    )
                  )}
                </div>

                <details open={!view.finished || view.status !== "completed"} className="group mt-4 pt-4 border-t border-border-default">
                  <summary className="text-[13.5px] font-semibold text-text-primary cursor-pointer select-none">
                    Papers ({papersRead} of {view.papers.length} read)
                  </summary>
                  <div className="pt-3">
                    <ReviewProgress view={view} running={running} />
                  </div>
                </details>
              </div>

              {!view.finished && live && (
                <div className="sheet px-8 sm:px-12 py-9" aria-live="off">
                  <h3 className="text-[12px] font-medium text-text-muted mb-2">Written so far</h3>
                  <MathMarkdown content={live} math={false} className="prose-read" />
                  {running && (
                    <p className="mt-5 flex items-center gap-2 text-[13px] text-text-muted">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      The introduction, comparison table, research gaps and references are added at the end.
                    </p>
                  )}
                </div>
              )}

              {view.error && (
                <div
                  role="alert"
                  className="p-4 rounded-[3px] bg-error/10 border-l-[3px] border-error flex items-start gap-2.5 text-text-secondary text-[13.5px]"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-error" aria-hidden="true" />
                  <p>{view.error.message}</p>
                </div>
              )}

              {view.finished && view.status === "completed" && view.markdown && (
                <ReviewDocument key={view.reviewId ?? "live"} view={view} save={review.save} onSave={() => void review.saveAsNote()} />
              )}
            </section>
          )}
        </div>

        <div className={view ? "max-w-2xl 2xl:max-w-none 2xl:sticky 2xl:top-20" : "lg:sticky lg:top-20"}>
          <ReviewHistory
            reviews={review.reviews}
            loading={review.historyLoading}
            error={review.historyError}
            activeReviewId={view?.reviewId ?? null}
            openingId={review.openingId}
            disabled={isRunning}
            hasMore={review.hasMoreHistory}
            loadingMore={review.loadingMoreHistory}
            onOpen={(record) => void review.openReview(record)}
            onLoadMore={review.loadMoreHistory}
          />
        </div>
      </div>
    </div>
  );
};
