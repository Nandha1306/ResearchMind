import axiosInstance from "./axios";
import { openAuthorizedStream } from "./ai.api";
import type { ReviewPage, ReviewRecord } from "../types/review.types";

export interface ReviewRequest {
  workspaceId: string;
  documentIds: string[];
  focus?: string;
  /** Only `true` lets the backup AI provider read the papers (their text may go there). */
  allowBackupProvider?: boolean;
}

export interface ReviewOptions {
  /** The backup AI provider the form may offer, by name; null when none is configured. */
  backupProvider: { label: string } | null;
}

/** Start a literature review: the reader yields the SSE events of docs/reference/api.md §5c. */
export const streamReview = (
  request: ReviewRequest,
  signal?: AbortSignal
): Promise<ReadableStreamDefaultReader<Uint8Array>> =>
  openAuthorizedStream(
    "/ai/generate-review",
    request,
    signal,
    "You've reached the hourly limit for literature reviews. Please try again later."
  );

/** What the review form may offer (GET /api/ai/review-options). */
export const fetchReviewOptions = async (): Promise<ReviewOptions> => {
  const response = await axiosInstance.get("/ai/review-options");
  const backup = response.data?.data?.backupProvider;
  return { backupProvider: backup && typeof backup.label === "string" ? { label: backup.label.slice(0, 60) } : null };
};

/** The caller's own reviews in a workspace, newest first (without the review text). */
export const fetchReviews = async (workspaceId: string, cursor: string | null, limit = 20): Promise<ReviewPage> => {
  const response = await axiosInstance.get(`/ai/reviews/workspace/${workspaceId}`, {
    params: { limit, ...(cursor ? { cursor } : {}) },
  });
  return { data: response.data.data ?? [], meta: response.data.meta };
};

/** One stored review in full (Markdown, cards, themes, citation report). */
export const fetchReview = async (reviewId: string): Promise<ReviewRecord> => {
  const response = await axiosInstance.get(`/ai/reviews/${reviewId}`);
  return response.data.data;
};
