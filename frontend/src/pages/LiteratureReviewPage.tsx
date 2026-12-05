import React, { useMemo, useState } from "react";
import { AlertCircle, BookOpen, Loader2, Play, RotateCcw, Sparkles, Square } from "lucide-react";
import { useWorkspaceStore } from "../store/workspace.store";
import { useWorkspaceDocuments } from "../hooks/useDocuments";
import { useLiteratureReview } from "../hooks/useLiteratureReview";
import { Button } from "../components/ui/button";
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

  return (
    <div className="p-4 sm:p-6 space-y-6 max-w-7xl mx-auto w-full min-h-[calc(100vh-3.5rem)] flex flex-col">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-border-default pb-5">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-accent-bg text-accent-primary text-[10px] font-bold border border-accent-primary/20 select-none">
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Full-paper reading · checked citations</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-text-primary tracking-tight">Literature Review</h1>
          <p className="text-[13px] text-text-secondary">
            Select {MIN_REVIEW_PAPERS} to {MAX_REVIEW_PAPERS} papers from{" "}
            <strong className="text-text-primary">{currentWorkspace?.name || "this workspace"}</strong>. Each paper is
            read in full; you get themed sections with citations, a comparison table and references.
          </p>
        </div>
        {view && (
          <Button
            onClick={review.clear}
            variant="outline"
            disabled={running}
            className="text-[12px] h-9 px-3 rounded-lg self-start sm:self-auto"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            New review
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 flex-1 items-start">
        <div className="lg:col-span-8 space-y-6">
          {!view && (
            <form onSubmit={start} className="bg-bg-surface border border-border-default rounded-xl p-5 space-y-5 shadow-sm">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-text-primary">1. Papers</h2>
                  <span className="text-[11px] text-text-muted" aria-live="polite">
                    {liveSelection.length} of {MAX_REVIEW_PAPERS} selected
                  </span>
                </div>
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

              <div className="space-y-2">
                <label htmlFor="review-focus" className="text-sm font-semibold text-text-primary block">
                  2. Focus <span className="text-[11px] font-normal text-text-muted">(optional)</span>
                </label>
                <input
                  id="review-focus"
                  value={focus}
                  onChange={(e) => setFocus(e.target.value)}
                  maxLength={MAX_REVIEW_FOCUS_LENGTH}
                  placeholder="e.g. evaluation methods for retrieval-augmented generation"
                  aria-invalid={focusProblem ? true : undefined}
                  aria-describedby="review-focus-help"
                  className="w-full h-9 px-3 rounded-lg bg-bg-elevated border border-border-subtle focus:border-accent-primary text-[12.5px] text-text-primary placeholder:text-text-muted outline-none"
                />
                <p id="review-focus-help" className={`text-[11px] ${focusProblem ? "text-error" : "text-text-muted"}`}>
                  {focusProblem ?? `The angle the review should take; it also becomes the title. ${focus.length}/${MAX_REVIEW_FOCUS_LENGTH}`}
                </p>
              </div>

              {review.backupProvider && (
                <div className="flex items-start gap-2.5 p-3 rounded-lg bg-bg-elevated border border-border-subtle">
                  <input
                    id="review-allow-backup"
                    type="checkbox"
                    checked={allowBackup}
                    onChange={(e) => setAllowBackup(e.target.checked)}
                    aria-describedby="review-allow-backup-help"
                    className="mt-0.5 w-4 h-4 accent-[var(--color-accent-primary)] cursor-pointer shrink-0"
                  />
                  <div className="space-y-0.5">
                    <label htmlFor="review-allow-backup" className="text-[12.5px] font-semibold text-text-primary cursor-pointer">
                      These papers are public. If the main AI is busy, {review.backupProvider.label} may read them.
                    </label>
                    <p id="review-allow-backup-help" className="text-[11px] text-text-muted">
                      Makes long reviews much faster. {review.backupProvider.label} may use this text to improve its
                      products: leave it unticked for private or unpublished work.
                    </p>
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-3 border-t border-border-subtle">
                <p className="text-[11px] text-text-muted">
                  {selectionProblem && liveSelection.length > 0
                    ? selectionProblem
                    : "Long papers take a few minutes: each one is read in parts. Up to 5 reviews per hour."}
                </p>
                <Button
                  type="submit"
                  disabled={Boolean(selectionProblem || focusProblem) || !workspaceId}
                  className="bg-accent-primary hover:bg-accent-hover disabled:bg-bg-elevated disabled:text-text-muted text-white text-[12px] h-9 px-4 rounded-lg font-semibold shrink-0"
                >
                  Write review
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                </Button>
              </div>
            </form>
          )}

          {review.openError && (
            <div role="alert" className="p-3.5 rounded-lg bg-destructive/10 border border-destructive/30 flex items-start gap-2.5 text-destructive text-[12.5px]">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
              <p>{review.openError}</p>
            </div>
          )}

          {view && (
            <section
              aria-labelledby="review-heading"
              aria-busy={running}
              className="bg-bg-surface border border-border-default rounded-xl p-5 space-y-5 shadow-sm"
            >
              <div className="flex items-start justify-between gap-3 border-b border-border-subtle pb-3">
                <div className="flex items-start gap-2 min-w-0">
                  <BookOpen className="w-4 h-4 mt-0.5 text-accent-primary shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <h2 id="review-heading" className="text-sm font-semibold text-text-primary break-words">
                      {view.title}
                    </h2>
                    {view.createdAt && (
                      <p className="text-[11px] text-text-muted">
                        {new Date(view.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                      </p>
                    )}
                  </div>
                </div>
                {running ? (
                  <Button
                    type="button"
                    onClick={review.stop}
                    className="bg-destructive/10 hover:bg-destructive/20 text-destructive border border-destructive/30 text-[12px] h-8 px-3 rounded-lg font-semibold shrink-0"
                  >
                    <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                    Stop
                  </Button>
                ) : (
                  view.status && (
                    <span className="text-[11px] text-text-muted shrink-0">
                      {view.status === "completed" ? "Completed" : "Failed"}
                    </span>
                  )
                )}
              </div>

              <details open={!view.finished || view.status !== "completed"} className="group">
                <summary className="text-[11px] font-bold uppercase tracking-wider text-text-muted cursor-pointer select-none">
                  Papers ({view.papers.filter((p) => p.status === "done").length} of {view.papers.length} read)
                </summary>
                <div className="pt-3">
                  <ReviewProgress view={view} running={running} />
                </div>
              </details>

              {!view.finished && live && (
                <div className="space-y-2 border-t border-border-subtle pt-4" aria-live="off">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Written so far</h3>
                  <MathMarkdown content={live} math={false} className="text-[13.5px]" />
                  {running && (
                    <p className="flex items-center gap-2 text-[11.5px] text-text-muted">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      The introduction, comparison table, research gaps and references are added at the end.
                    </p>
                  )}
                </div>
              )}

              {view.error && (
                <div
                  role="alert"
                  className="p-3.5 rounded-lg bg-destructive/10 border border-destructive/30 flex items-start gap-2.5 text-destructive text-[12.5px]"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                  <p>{view.error.message}</p>
                </div>
              )}

              {view.finished && view.status === "completed" && view.markdown && (
                <ReviewDocument key={view.reviewId ?? "live"} view={view} save={review.save} onSave={() => void review.saveAsNote()} />
              )}
            </section>
          )}
        </div>

        <div className="lg:col-span-4">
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
