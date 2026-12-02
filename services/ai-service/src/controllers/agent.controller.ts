import { Request, Response } from "express";
import { asyncHandler } from "../../../../packages/shared/errors/asyncHandler";
import { describeErrorForLog } from "../../../../packages/shared/errors/safe-error";
import { parseListPage } from "../../../../packages/shared/http/list-page";
import { checkWorkspaceMembership } from "../utils/workspace-checker";
import { timeouts } from "../config/timeouts";
import { AGENT_ERROR_MESSAGES, runAgent, type AgentEventType } from "../agent/agent.service";
import { agentLimits } from "../agent/agent.config";
import { approveRun, rejectRun } from "../agent/agent-approval.service";
import {
  AGENT_RUN_PAGE_DEFAULT,
  AGENT_RUN_PAGE_MAX,
  getWorkspaceAgentRuns,
  saveAgentRun,
} from "../agent/agent-run.service";

/** The agent runner (a property so tests can replace it). */
export const agentRunner = { run: runAgent };

export const AGENT_SAVE_FAILED_MESSAGE =
  "The proposed changes could not be saved for approval, so nothing will be changed. Please try again.";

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
 * POST /api/ai/agent { workspaceId, instruction } -- Server-Sent Events:
 *   step         { index, tool, input }
 *   step_result  { index, ok, summary, durationMs }
 *   answer       { text, limitReached }
 *   error        { code, message }
 *   done         { runId, status }
 * Same stream handling as /api/ai/query: heartbeat comments, and a client
 * disconnect aborts the run (LLM call and tools) without storing anything.
 */
export const agentStreamHandler = asyncHandler(async (req: Request, res: Response) => {
  const userId = userIdOf(req);
  const { workspaceId, instruction } = req.body;
  if (!userId) return res.status(401).json({ success: false, message: "Authentication required" });
  if (!(await denyUnlessMember(req, res, workspaceId, String(userId)))) return;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");

  const disconnect = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) disconnect.abort();
  });

  const emit = (event: AgentEventType, data: unknown) => {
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
    const outcome = await agentRunner.run({
      workspaceId,
      userId: String(userId),
      authHeader: String(req.headers.authorization),
      instruction,
      emit,
      signal: disconnect.signal,
    });

    // A run the client abandoned is never stored (ISS-015 rule).
    if (outcome.status === "aborted" || disconnect.signal.aborted) return;

    const proposals = outcome.proposals ?? [];
    const awaiting = outcome.status === "completed" && proposals.length > 0;
    const expiresAt = awaiting ? new Date(Date.now() + agentLimits.approvalTtlMs()) : null;
    const status = awaiting ? "awaiting_approval" : outcome.status;

    const runId = await saveAgentRun({
      workspaceId,
      userId: String(userId),
      instruction,
      answer: outcome.answer,
      status,
      errorCode: outcome.errorCode,
      steps: outcome.steps,
      actions: proposals.map((p) => ({ ...p, status: "proposed" as const, resultId: null, error: null })),
      expiresAt,
      rounds: outcome.rounds,
      aiModel: outcome.aiModel,
      durationMs: Date.now() - started,
    });

    if (awaiting) {
      if (runId) {
        emit("approval_required", {
          runId,
          expiresAt: expiresAt!.toISOString(),
          actions: proposals.map((p) => ({ actionId: p.actionId, type: p.type, preview: p.preview, warnings: p.warnings })),
        });
      } else {
        // Without a stored run there is nothing to approve: say so plainly.
        emit("error", { code: "AGENT_SAVE_FAILED", message: AGENT_SAVE_FAILED_MESSAGE });
      }
    }
    emit("done", { runId, status: runId ? status : "failed" });
  } catch (err) {
    console.error("[ai-service] Agent stream handler error:", describeErrorForLog(err));
    emit("error", { code: "AGENT_FAILED", message: AGENT_ERROR_MESSAGES.AGENT_FAILED });
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded && !res.destroyed) res.end();
  }
});

/** GET /api/ai/agent/runs/workspace/:workspaceId -- the caller's own runs, cursor-paged. */
export const getAgentRunsHandler = asyncHandler(async (req: Request, res: Response) => {
  const userId = userIdOf(req);
  const workspaceId = req.params.workspaceId as string;
  if (!userId) return res.status(401).json({ success: false, message: "Authentication required" });
  if (!(await denyUnlessMember(req, res, workspaceId, String(userId)))) return;

  const page = parseListPage(req.query as Record<string, unknown>, {
    defaultLimit: AGENT_RUN_PAGE_DEFAULT,
    maxLimit: AGENT_RUN_PAGE_MAX,
  });
  const { data, meta } = await getWorkspaceAgentRuns(workspaceId, String(userId), page);
  return res.status(200).json({ success: true, data, meta });
});

/**
 * POST /api/ai/agent/runs/:runId/approve { actionIds? } (Phase 5, PR 2).
 * Performs the run's proposed changes (all, or the listed subset; the others
 * are marked rejected) with the caller's own token. Single use.
 */
export const approveAgentRunHandler = asyncHandler(async (req: Request, res: Response) => {
  const userId = userIdOf(req);
  if (!userId) return res.status(401).json({ success: false, message: "Authentication required" });
  const outcome = await approveRun({
    runId: String(req.params.runId),
    userId: String(userId),
    authHeader: String(req.headers.authorization),
    actionIds: req.body?.actionIds,
  });
  return res.status(200).json({ success: true, data: outcome });
});

/** POST /api/ai/agent/runs/:runId/reject -- discards the run's proposed changes. */
export const rejectAgentRunHandler = asyncHandler(async (req: Request, res: Response) => {
  const userId = userIdOf(req);
  if (!userId) return res.status(401).json({ success: false, message: "Authentication required" });
  const outcome = await rejectRun({
    runId: String(req.params.runId),
    userId: String(userId),
    authHeader: String(req.headers.authorization),
  });
  return res.status(200).json({ success: true, data: outcome });
});
