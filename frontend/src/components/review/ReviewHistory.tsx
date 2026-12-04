import React from "react";
import { ChevronRight, History, Loader2 } from "lucide-react";
import type { ReviewRecord } from "../../types/review.types";

interface ReviewHistoryProps {
  reviews: ReviewRecord[];
  loading: boolean;
  error: Error | null;
  activeReviewId: string | null;
  /** The review being fetched to open. */
  openingId: string | null;
  /** A review is being written: stored reviews open once it ends. */
  disabled?: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onOpen: (review: ReviewRecord) => void;
  onLoadMore: () => void;
}

/** The user's own literature reviews in this workspace (private, like the agent runs). */
export const ReviewHistory: React.FC<ReviewHistoryProps> = ({
  reviews,
  loading,
  error,
  activeReviewId,
  openingId,
  disabled = false,
  hasMore,
  loadingMore,
  onOpen,
  onLoadMore,
}) => (
  <aside
    aria-labelledby="review-history-heading"
    className="bg-bg-surface border border-border-default rounded-xl p-4 space-y-4 shadow-sm lg:sticky lg:top-20 print:hidden"
  >
    <div className="flex items-center gap-2 border-b border-border-subtle pb-3">
      <History className="w-4 h-4 text-accent-primary" aria-hidden="true" />
      <h2 id="review-history-heading" className="text-sm font-bold text-text-primary">
        Your reviews
      </h2>
    </div>

    {loading ? (
      <div className="py-8 flex flex-col items-center gap-2 text-text-secondary">
        <Loader2 className="w-5 h-5 animate-spin text-accent-primary" aria-hidden="true" />
        <span className="text-[11px]">Loading reviews…</span>
      </div>
    ) : error ? (
      <p className="py-6 text-center text-[12px] text-error">Your reviews could not be loaded. Please refresh the page.</p>
    ) : reviews.length === 0 ? (
      <div className="py-8 text-center space-y-1">
        <p className="text-[12px] text-text-secondary">You have no literature reviews in this workspace yet.</p>
        <p className="text-[11px] text-text-muted">Only you can see your reviews.</p>
      </div>
    ) : (
      <div className="space-y-2.5 max-h-[calc(100vh-16rem)] overflow-y-auto no-scrollbar pr-1">
        <ul className="space-y-2.5">
          {reviews.map((review) => {
            const read = review.papers?.length ?? 0;
            const total = review.documentIds?.length ?? read;
            return (
              <li key={review._id}>
                <button
                  type="button"
                  onClick={() => onOpen(review)}
                  disabled={disabled || openingId !== null}
                  title={disabled ? "Available when the review being written has finished" : undefined}
                  aria-current={activeReviewId === review._id ? "true" : undefined}
                  className={`w-full p-3 rounded-lg border text-left transition-all cursor-pointer group ${disabled ? "disabled:cursor-not-allowed disabled:opacity-60" : "disabled:cursor-wait"} ${
                    activeReviewId === review._id
                      ? "bg-accent-bg border-accent-primary"
                      : "bg-bg-elevated hover:bg-bg-elevated/80 border-border-subtle"
                  }`}
                >
                  <span className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="text-[12px] font-semibold truncate text-text-primary group-hover:text-accent-primary">
                      {review.title}
                    </span>
                    {openingId === review._id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-primary shrink-0" aria-label="Opening" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-text-muted shrink-0" aria-hidden="true" />
                    )}
                  </span>
                  <span className="flex items-center justify-between gap-2 text-[10px] text-text-muted">
                    <span
                      className={`px-1.5 py-0.5 rounded border font-semibold ${
                        review.status === "completed"
                          ? "text-success bg-success/10 border-success/30"
                          : "text-error bg-error/10 border-error/30"
                      }`}
                    >
                      {review.status === "completed" ? `${read} of ${total} papers` : "Failed"}
                    </span>
                    <span>{new Date(review.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {hasMore && (
          <button
            type="button"
            onClick={onLoadMore}
            disabled={loadingMore}
            className="w-full py-2 text-[12px] font-semibold text-accent-primary hover:underline disabled:opacity-60 cursor-pointer"
          >
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
    )}
  </aside>
);
