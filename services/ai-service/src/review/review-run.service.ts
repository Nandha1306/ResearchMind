import { ReviewRun } from "../models/ReviewRun";
import { describeErrorForLog } from "../../../../packages/shared/errors/safe-error";
import { afterCursor, pageSort, toPage, type ListPageRequest } from "../../../../packages/shared/http/list-page";
import type { ReviewResult } from "./review.service";

export interface SaveReviewRunInput extends Omit<ReviewResult, "status"> {
  workspaceId: string;
  userId: string;
  focus: string | null;
  documentIds: string[];
  status: "completed" | "failed";
  durationMs: number;
}

/** Store a finished review. A storage failure is logged; the user still has the review. */
export const saveReviewRun = async (input: SaveReviewRunInput): Promise<string | null> => {
  try {
    const run = await ReviewRun.create(input);
    return run._id.toString();
  } catch (error) {
    console.error("[ai-service] Failed to save a literature review:", describeErrorForLog(error));
    return null;
  }
};

export const REVIEW_PAGE_DEFAULT = 20;
export const REVIEW_PAGE_MAX = 100;

/**
 * Fields the history list never returns: the review text and the paper cards
 * (a review can be tens of thousands of characters; GET /reviews/:id returns
 * it), and the owner id (the history is the caller's own).
 */
export const REVIEW_LIST_PROJECTION = "-markdown -papers.card -userId -__v";

/** The caller's own reviews in a workspace, newest first, cursor-paged (private, like SEC-023). */
export const getWorkspaceReviews = async (
  workspaceId: string,
  userId: string,
  page: ListPageRequest = { limit: REVIEW_PAGE_DEFAULT, cursor: null }
) => {
  const rows = await ReviewRun.find({ workspaceId, userId, ...afterCursor(page.cursor, -1) })
    .select(REVIEW_LIST_PROJECTION)
    .sort(pageSort(-1))
    .limit(page.limit + 1)
    .lean();
  return toPage(rows as any[], page.limit);
};

/** One of the caller's own reviews, or null (also for another user's review). */
export const getOwnReview = async (reviewId: string, userId: string) =>
  ReviewRun.findOne({ _id: reviewId, userId }).select("-userId -__v").lean();
