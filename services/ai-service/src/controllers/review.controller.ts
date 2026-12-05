import { Request, Response } from "express";
import { asyncHandler } from "../../../../packages/shared/errors/asyncHandler";
import { describeErrorForLog } from "../../../../packages/shared/errors/safe-error";
import { parseListPage } from "../../../../packages/shared/http/list-page";
import { checkWorkspaceMembership } from "../utils/workspace-checker";
import { timeouts } from "../config/timeouts";
import { reviewLimits } from "../review/review.config";
import { backupLlm } from "../config/backup-llm";
import { REVIEW_ERROR_MESSAGES, runReview, type ReviewEventType } from "../review/review.service";
import {
  REVIEW_PAGE_DEFAULT,
  REVIEW_PAGE_MAX,
  getOwnReview,
  getWorkspaceReviews,
  saveReviewRun,
} from "../review/review-run.service";

/** The review runner (a property so tests can replace it). */
export const reviewRunner = { run: runReview };

const OBJECT_ID = /^[a-f0-9]{24}$/i;

const userIdOf = (req: Request) => (req as any).user?.userId || (req as any).user?.id;

const denyUnlessMember = async (req: Request, res: Response, workspaceId: string, userId: string) => {
  const isMember = await checkWorkspaceMembership(workspaceId, userId, req.headers.authorization);
  if (!isMember) {
    res.status(403).json({ success: false, message: "Access denied. You are not a member of this workspace." });
    return false;
  }
  return true;
};

/**
 * POST /api/ai/generate-review { workspaceId, documentIds, focus?, allowBackupProvider? } (Phase 6)
 * -- Server-Sent Events (docs/reference/api.md §5c):
 *   start           { title, papers: [{ paperId, documentId }] }
 *   paper_start     { paperId }
 *   paper_progress  { paperId, part, parts, fallback }
 *   paper_done      { paperId, ok, title, authors, year, coverage, cached, readBy } | { paperId, ok: false, reason, message }
 *   rate_limited    { seconds, paperId? }
 *   provider_switch { provider: "backup" | "primary", label, reason, paperId? }
 *   stage           { stage: "themes" | "frame" }
 *   themes          { themes: [{ key, name, description, paperIds }], labels: { P1: "Kumar et al., 2023" } }
 *   section_start   { key, title }
 *   token           { key, text }
 *   section_done    { key }
 *   error           { code, message, retryAfterSeconds? }
 *   done            { reviewId, status, title, markdown, citationReport, skippedPapers }
 * Same stream handling as /api/ai/query and /api/ai/agent: heartbeat
 * comments, and a client disconnect stops the run without storing anything.
 */
export const generateReviewHandler = asyncHandler(async (req: Request, res: Response) => {
  const userId = userIdOf(req);
  if (!userId) return res.status(401).json({ success: false, message: "Authentication required" });
  const workspaceId: string = req.body.workspaceId;
  const documentIds: string[] = req.body.documentIds.map((id: string) => id.toLowerCase());
  const focus: string | null = req.body.focus ? String(req.body.focus) : null;
  // Only an explicit true allows the backup provider (the papers' text may go there).
  const allowBackupProvider = req.body.allowBackupProvider === true;

  const maxPapers = reviewLimits.maxPapers();
  if (documentIds.length > maxPapers) {
    return res.status(400).json({ success: false, message: `Select at most ${maxPapers} papers` });
  }
  if (!(await denyUnlessMember(req, res, workspaceId, String(userId)))) return;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");

  const disconnect = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) disconnect.abort();
  });

  const emit = (event: ReviewEventType, data: unknown) => {
    if (disconnect.signal.aborted || res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  res.flushHeaders?.();
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, timeouts.sseHeartbeatMs());
  res.once("close", () => clearInterval(heartbeat));

  const started = Date.now();
  try {
    const outcome = await reviewRunner.run({
      workspaceId,
      userId: String(userId),
      documentIds,
      focus,
      allowBackupProvider,
      emit,
      signal: disconnect.signal,
    });

    // A review the client abandoned is never stored (ISS-015 rule).
    if (outcome.status === "aborted" || disconnect.signal.aborted) return;

    const reviewId = await saveReviewRun({
      ...outcome,
      status: outcome.status,
      workspaceId,
      userId: String(userId),
      focus,
      documentIds,
      durationMs: Date.now() - started,
    });

    emit(
      "done",
      outcome.status === "completed"
        ? {
            reviewId,
            status: "completed",
            title: outcome.title,
            markdown: outcome.markdown,
            citationReport: outcome.citationReport,
            skippedPapers: outcome.skippedPapers,
          }
        : { reviewId, status: "failed" }
    );
  } catch (err) {
    console.error("[ai-service] Review stream handler error:", describeErrorForLog(err));
    emit("error", { code: "REVIEW_FAILED", message: REVIEW_ERROR_MESSAGES.REVIEW_FAILED });
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded && !res.destroyed) res.end();
  }
});

/** GET /api/ai/reviews/workspace/:workspaceId -- the caller's own reviews, cursor-paged (no review text). */
export const getReviewsHandler = asyncHandler(async (req: Request, res: Response) => {
  const userId = userIdOf(req);
  const workspaceId = req.params.workspaceId as string;
  if (!userId) return res.status(401).json({ success: false, message: "Authentication required" });
  if (!(await denyUnlessMember(req, res, workspaceId, String(userId)))) return;

  const page = parseListPage(req.query as Record<string, unknown>, {
    defaultLimit: REVIEW_PAGE_DEFAULT,
    maxLimit: REVIEW_PAGE_MAX,
  });
  const { data, meta } = await getWorkspaceReviews(workspaceId, String(userId), page);
  return res.status(200).json({ success: true, data, meta });
});

/**
 * GET /api/ai/reviews/:reviewId -- one of the caller's own reviews, in full.
 * 404 for a missing id or another user's review (not told apart); 403 when the
 * caller is no longer a member of the review's workspace.
 */
export const getReviewHandler = asyncHandler(async (req: Request, res: Response) => {
  const userId = userIdOf(req);
  if (!userId) return res.status(401).json({ success: false, message: "Authentication required" });
  const reviewId = String(req.params.reviewId);
  const notFound = () => res.status(404).json({ success: false, message: "Review not found" });
  if (!OBJECT_ID.test(reviewId)) return notFound();

  const review = await getOwnReview(reviewId, String(userId));
  if (!review) return notFound();
  if (!(await denyUnlessMember(req, res, review.workspaceId, String(userId)))) return;
  return res.status(200).json({ success: true, data: review });
});

/**
 * GET /api/ai/review-options -- what the review form may offer. Only the
 * backup provider's display name ("Google Gemini"), never its model, key or URL.
 */
export const getReviewOptionsHandler = (_req: Request, res: Response) => {
  const backup = backupLlm();
  res.json({ success: true, data: { backupProvider: backup ? { label: backup.label } : null } });
};
