import React from "react";
import { Loader2 } from "lucide-react";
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
  <aside aria-labelledby="review-history-heading" className="print:hidden">
    <h2 id="review-history-heading" className="section-title mb-3">
      Your reviews
    </h2>

    {loading ? (
      <p className="flex items-center gap-2 py-4 text-[13.5px] text-text-muted">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        Loading reviews…
      </p>
    ) : error ? (
      <p className="py-4 text-[13.5px] text-error">Your reviews could not be loaded. Please refresh the page.</p>
    ) : reviews.length === 0 ? (
      <div className="py-4 border-t border-border-default space-y-1">
        <p className="text-[13.5px] text-text-secondary">You have no literature reviews in this workspace yet.</p>
        <p className="text-[12px] text-text-muted">Only you can see your reviews.</p>
      </div>
    ) : (
      <div className="max-h-[calc(100vh-14rem)] overflow-y-auto no-scrollbar">
        <ul className="border-t border-border-default divide-y divide-border-default">
          {reviews.map((review) => {
            const read = review.papers?.length ?? 0;
            const total = review.documentIds?.length ?? read;
            const current = activeReviewId === review._id;
            return (
              <li key={review._id}>
                <button
                  type="button"
                  onClick={() => onOpen(review)}
                  disabled={disabled || openingId !== null}
                  title={disabled ? "Available when the review being written has finished" : undefined}
                  aria-current={current ? "true" : undefined}
                  className={`w-full text-left py-3 px-2 transition-colors cursor-pointer ${disabled ? "disabled:cursor-not-allowed disabled:opacity-60" : "disabled:cursor-wait"} ${
                    current ? "bg-accent-bg" : "hover:bg-text-primary/[0.04]"
                  }`}
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="text-[13.5px] font-semibold leading-snug text-text-primary line-clamp-2 break-words">
                      {review.title}
                    </span>
                    {openingId === review._id && (
                      <Loader2 className="w-3.5 h-3.5 mt-0.5 animate-spin text-text-muted shrink-0" aria-label="Opening" />
                    )}
                  </span>
                  <span className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px] text-text-muted">
                    <span className={review.status === "completed" ? "tag tag-green" : "tag tag-red"}>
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
            className="mt-2 w-full py-2 link-ink text-[13.5px] disabled:opacity-60"
          >
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
    )}
  </aside>
);
