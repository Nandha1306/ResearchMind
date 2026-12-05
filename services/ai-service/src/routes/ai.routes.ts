import { Router } from "express";
import { authenticate } from "../../../../packages/shared/auth/authenticate";
import { validate } from "../../../../packages/validation/validation";
import {
  semanticSearchSchema,
  ragQuerySchema,
} from "../../../../packages/validation/schemas/ai.schema";
import {
  searchHandler,
  queryStreamHandler,
  getSessionsHandler,
} from "../controllers/query.controller";

import { summarizeMeeting } from "../controllers/meeting.controller";
import { summarizeMeetingSchema, agentRunSchema, agentApproveSchema } from "../../../../packages/validation/schemas/ai.schema";
import {
  agentStreamHandler,
  getAgentRunsHandler,
  approveAgentRunHandler,
  rejectAgentRunHandler,
} from "../controllers/agent.controller";
import { requireWorkspaceMembership } from "../middlewares/workspace.middleware";
import { generateReviewSchema } from "../../../../packages/validation/schemas/ai.schema";
import { generateReviewHandler, getReviewHandler, getReviewOptionsHandler, getReviewsHandler } from "../controllers/review.controller";

const router = Router();

/** POST /api/ai/search - Pure vector retrieval debugging endpoint */
router.post(
  "/search",
  authenticate,
  validate(semanticSearchSchema),
  searchHandler
);

/** POST /api/ai/query - Full SSE streaming RAG generation & citation endpoint */
router.post(
  "/query",
  authenticate,
  validate(ragQuerySchema),
  queryStreamHandler
);

/** GET /api/ai/sessions/workspace/:workspaceId - Recent Q&A sessions for workspace */
router.get(
  "/sessions/workspace/:workspaceId",
  authenticate,
  getSessionsHandler
);

router.post(
  "/summarize-meeting",
  authenticate,
  requireWorkspaceMembership,
  validate(summarizeMeetingSchema),
  summarizeMeeting
);

/** POST /api/ai/agent - AI agent run (Phase 5): tool steps and the answer over SSE. */
router.post(
  "/agent",
  authenticate,
  validate(agentRunSchema),
  agentStreamHandler
);

/** GET /api/ai/agent/runs/workspace/:workspaceId - the caller's own agent runs (paged). */
router.get(
  "/agent/runs/workspace/:workspaceId",
  authenticate,
  getAgentRunsHandler
);

/** POST /api/ai/agent/runs/:runId/approve - perform the run's proposed changes (Phase 5, PR 2). */
router.post(
  "/agent/runs/:runId/approve",
  authenticate,
  validate(agentApproveSchema),
  approveAgentRunHandler
);

/** POST /api/ai/agent/runs/:runId/reject - discard the run's proposed changes. */
router.post(
  "/agent/runs/:runId/reject",
  authenticate,
  rejectAgentRunHandler
);

/** POST /api/ai/generate-review - literature review from selected papers (Phase 6), over SSE. */
router.post(
  "/generate-review",
  authenticate,
  validate(generateReviewSchema),
  generateReviewHandler
);

/** GET /api/ai/review-options - whether a backup AI provider can be offered on the review form (its name only). */
router.get(
  "/review-options",
  authenticate,
  getReviewOptionsHandler
);

/** GET /api/ai/reviews/workspace/:workspaceId - the caller's own reviews (paged, no review text). */
router.get(
  "/reviews/workspace/:workspaceId",
  authenticate,
  getReviewsHandler
);

/** GET /api/ai/reviews/:reviewId - one of the caller's own reviews, in full. */
router.get(
  "/reviews/:reviewId",
  authenticate,
  getReviewHandler
);

export default router;
