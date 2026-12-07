/**
 * AI agent (Phase 5) as the client sees it: the live event stream of
 * POST /api/ai/agent, the stored run history, and approval outcomes.
 * Server reference: docs/reference/api.md §5a and §5b.
 */

export type AgentActionType = "create_task" | "create_document" | "post_channel_message";

export type AgentActionStatus = "proposed" | "done" | "failed" | "rejected" | "expired";

export type AgentRunStatus =
  | "completed"
  | "failed"
  | "awaiting_approval"
  | "executing"
  | "approved"
  | "partially_failed"
  | "rejected"
  | "expired";

/** One tool call of a run: announced by `step`, finished by `step_result`. */
export interface AgentStep {
  index: number;
  tool: string;
  input: Record<string, unknown>;
  /** null while the tool is still running (live runs only). */
  ok: boolean | null;
  summary: string;
  durationMs: number | null;
}

/** A change the agent proposed (no arguments: the preview describes it). */
export interface AgentAction {
  actionId: string;
  type: AgentActionType;
  preview: string;
  warnings: string[];
  status: AgentActionStatus;
  /** The created task or note id once done. */
  resultId: string | null;
  /** A fixed message when the action failed. */
  error: string | null;
}

/** A stored run, as GET /api/ai/agent/runs/workspace/:workspaceId lists it. */
export interface AgentRunRecord {
  _id: string;
  workspaceId: string;
  instruction: string;
  answer: string;
  status: AgentRunStatus;
  errorCode: string | null;
  steps: Array<Omit<AgentStep, "ok" | "durationMs"> & { ok: boolean; durationMs: number }>;
  actions: AgentAction[];
  expiresAt: string | null;
  decidedAt: string | null;
  rounds: number;
  aiModel: string;
  durationMs: number;
  createdAt: string;
}

export interface AgentRunPage {
  data: AgentRunRecord[];
  meta: { limit: number; nextCursor: string | null; hasMore: boolean };
}

/** The result of approving or rejecting a run. */
export interface AgentDecisionResult {
  runId: string;
  status: AgentRunStatus;
  actions: Array<Pick<AgentAction, "actionId" | "type" | "preview" | "status" | "resultId" | "error">>;
}

/** Events of the agent stream (`: ping` heartbeats are ignored). */
export type AgentStreamEvent =
  | { type: "step"; index: number; tool: string; input: Record<string, unknown> }
  | { type: "step_result"; index: number; ok: boolean; summary: string; durationMs: number }
  | { type: "answer"; text: string; limitReached: boolean }
  | {
      type: "approval_required";
      runId: string;
      expiresAt: string;
      actions: Array<Pick<AgentAction, "actionId" | "type" | "preview" | "warnings">>;
    }
  | { type: "error"; code: string; message: string }
  | { type: "done"; runId: string | null; status: AgentRunStatus };
