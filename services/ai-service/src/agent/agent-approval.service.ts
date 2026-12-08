import mongoose from "mongoose";
import { AppError } from "../../../../packages/shared/errors/AppError";
import { describeErrorForLog } from "../../../../packages/shared/errors/safe-error";
import { AGENT_CLIENT_MESSAGE_PREFIX } from "../../../../packages/validation/schemas/chat.schema";
import { checkWorkspaceMembership } from "../utils/workspace-checker";
import { AgentRun, type IAgentAction, type IAgentRun } from "../models/AgentRun";
import { postAsUser } from "./service-clients";
import { AgentToolError, type AgentContext } from "./tools/types";

/**
 * Approval of an agent run's proposed changes (Phase 5, PR 2).
 *
 *   POST /api/ai/agent/runs/:runId/approve { actionIds? }  -> perform them
 *   POST /api/ai/agent/runs/:runId/reject                   -> discard them
 *
 * Rules:
 *  - only the run's own user (anyone else: 404, the run "does not exist");
 *  - the user must still be a member of the run's workspace (403);
 *  - only while the run is awaiting approval and before it expires (409 / 410);
 *  - single use: the status changes atomically (awaiting_approval ->
 *    executing), so a double click or a replay never performs anything twice;
 *  - every change is made with the user's own token, so task- and
 *    document-service apply their usual rules (membership, assignee checks);
 *  - tasks are created in one all-or-nothing bulk request whose importKey is
 *    derived from the run, so even a repeated request cannot create duplicates.
 */

const OBJECT_ID = /^[a-f0-9]{24}$/i;

export const APPROVAL_MESSAGES = {
  notFound: "Agent run not found.",
  notMember: "Access denied. You are not a member of this workspace.",
  expired: "These proposed changes have expired. Run the instruction again.",
  alreadyDecided: "These proposed changes were already approved or rejected.",
  nothingToApprove: "This run has no proposed changes.",
  invalidSelection: "actionIds must list proposed actions of this run.",
} as const;

export interface ActionOutcome {
  actionId: string;
  type: IAgentAction["type"];
  preview: string;
  status: IAgentAction["status"];
  resultId: string | null;
  error: string | null;
}

export interface ApprovalOutcome {
  runId: string;
  status: IAgentRun["status"];
  actions: ActionOutcome[];
}

const outcomeOf = (run: { _id: unknown; status: IAgentRun["status"]; actions: IAgentAction[] }): ApprovalOutcome => ({
  runId: String(run._id),
  status: run.status,
  actions: run.actions.map((a) => ({
    actionId: a.actionId,
    type: a.type,
    preview: a.preview,
    status: a.status,
    resultId: a.resultId ?? null,
    error: a.error ?? null,
  })),
});

/** Load the caller's own run and check workspace membership (404 / 403). */
const loadOwnRun = async (runId: string, userId: string, authHeader: string) => {
  if (!OBJECT_ID.test(runId) || !mongoose.Types.ObjectId.isValid(runId)) {
    throw new AppError(APPROVAL_MESSAGES.notFound, 404);
  }
  const run = await AgentRun.findOne({ _id: runId, userId }).lean<IAgentRun>();
  if (!run) throw new AppError(APPROVAL_MESSAGES.notFound, 404);
  const isMember = await checkWorkspaceMembership(run.workspaceId, userId, authHeader);
  if (!isMember) throw new AppError(APPROVAL_MESSAGES.notMember, 403);
  return run;
};

/** Mark an awaiting run whose time has passed as expired (idempotent). */
const expireIfDue = async (run: IAgentRun, now: Date): Promise<boolean> => {
  if (run.status !== "awaiting_approval" || !run.expiresAt || run.expiresAt > now) return false;
  await AgentRun.updateOne(
    { _id: run._id, status: "awaiting_approval" },
    {
      $set: {
        status: "expired",
        decidedAt: now,
        actions: run.actions.map((a) => ({ ...a, status: a.status === "proposed" ? "expired" : a.status })),
      },
    }
  );
  return true;
};

const refuseUndecidable = (run: IAgentRun): never => {
  if (run.actions.length === 0) throw new AppError(APPROVAL_MESSAGES.nothingToApprove, 409);
  if (run.status === "expired") throw new AppError(APPROVAL_MESSAGES.expired, 410);
  throw new AppError(APPROVAL_MESSAGES.alreadyDecided, 409);
};

const safeErrorMessage = (error: unknown, where: string): string => {
  if (error instanceof AgentToolError) return error.message;
  console.error(`[ai-service] Agent approval: ${where} failed:`, describeErrorForLog(error));
  return "The change could not be made because of an unexpected error.";
};

/** Perform the approved actions as the user. Pure with respect to the run record. */
const performActions = async (runId: string, workspaceId: string, actions: IAgentAction[], ctx: AgentContext) => {
  const results = new Map<string, { status: "done" | "failed"; resultId: string | null; error: string | null }>();

  const tasks = actions.filter((a) => a.type === "create_task");
  if (tasks.length > 0) {
    try {
      const body = await postAsUser(
        "task",
        `/api/tasks/workspaces/${encodeURIComponent(workspaceId)}/tasks/bulk`,
        {
          importKey: `agent-run:${runId}`,
          tasks: tasks.map((a) => ({
            boardId: a.args.boardId,
            title: a.args.title,
            description: a.args.description || undefined,
            priority: a.args.priority,
            assigneeId: a.args.assigneeId ?? null,
            dueDate: a.args.dueDate ?? null,
          })),
        },
        ctx
      );
      const created: any[] = Array.isArray(body.data) ? body.data : [];
      tasks.forEach((a, i) =>
        results.set(a.actionId, { status: "done", resultId: created[i]?._id ? String(created[i]._id) : null, error: null })
      );
    } catch (error) {
      const message = safeErrorMessage(error, "task creation");
      for (const a of tasks) results.set(a.actionId, { status: "failed", resultId: null, error: message });
    }
  }

  for (const a of actions.filter((x) => x.type === "create_document")) {
    try {
      const body = await postAsUser(
        "document",
        "/api/documents/notes",
        { workspaceId, title: a.args.title, content: a.args.content, noteType: a.args.noteType },
        ctx
      );
      results.set(a.actionId, { status: "done", resultId: body?.data?._id ? String(body.data._id) : null, error: null });
    } catch (error) {
      results.set(a.actionId, { status: "failed", resultId: null, error: safeErrorMessage(error, "note creation") });
    }
  }

  // Chat messages (Phase 7): posted as the user, so chat-service checks that they can still post there.
  // The clientMessageId is fixed per action: a retried request posts it once, and "agent:" marks it "via AI Agent".
  for (const a of actions.filter((x) => x.type === "post_channel_message")) {
    try {
      const body = await postAsUser(
        "chat",
        `/api/chat/workspaces/${encodeURIComponent(workspaceId)}/channels/${encodeURIComponent(String(a.args.channelId))}/messages`,
        { body: a.args.body, clientMessageId: `${AGENT_CLIENT_MESSAGE_PREFIX}${runId}:${a.actionId}` },
        ctx
      );
      results.set(a.actionId, { status: "done", resultId: body?.data?._id ? String(body.data._id) : null, error: null });
    } catch (error) {
      results.set(a.actionId, { status: "failed", resultId: null, error: safeErrorMessage(error, "chat message") });
    }
  }
  return results;
};

export const approveRun = async ({
  runId,
  userId,
  authHeader,
  actionIds,
}: {
  runId: string;
  userId: string;
  authHeader: string;
  actionIds?: string[];
}): Promise<ApprovalOutcome> => {
  const run = await loadOwnRun(runId, userId, authHeader);
  const now = new Date();
  if (await expireIfDue(run, now)) throw new AppError(APPROVAL_MESSAGES.expired, 410);
  if (run.status !== "awaiting_approval") refuseUndecidable(run);

  const proposedIds = new Set(run.actions.filter((a) => a.status === "proposed").map((a) => a.actionId));
  const selected = actionIds === undefined ? [...proposedIds] : [...new Set(actionIds)];
  if (selected.length === 0 || selected.some((id) => !proposedIds.has(id))) {
    throw new AppError(APPROVAL_MESSAGES.invalidSelection, 400);
  }

  // Single use: only one request can move the run out of awaiting_approval.
  const claimed = await AgentRun.findOneAndUpdate(
    { _id: run._id, userId, status: "awaiting_approval", expiresAt: { $gt: now } },
    { $set: { status: "executing", decidedAt: now } },
    { returnDocument: "after" }
  ).lean<IAgentRun>();
  if (!claimed) {
    const current = await AgentRun.findById(run._id).lean<IAgentRun>();
    if (current && (await expireIfDue(current, new Date()))) throw new AppError(APPROVAL_MESSAGES.expired, 410);
    refuseUndecidable(current ?? run);
  }

  const chosen = new Set(selected);
  const toPerform = claimed!.actions.filter((a) => chosen.has(a.actionId));
  const ctx: AgentContext = { workspaceId: claimed!.workspaceId, userId, authHeader, signal: new AbortController().signal };
  const results = await performActions(String(claimed!._id), claimed!.workspaceId, toPerform, ctx);

  const actions: IAgentAction[] = claimed!.actions.map((a) => {
    const r = results.get(a.actionId);
    if (r) return { ...a, ...r };
    return { ...a, status: "rejected" };
  });
  const anyFailed = actions.some((a) => a.status === "failed");
  const status: IAgentRun["status"] = anyFailed ? "partially_failed" : "approved";
  await AgentRun.updateOne({ _id: claimed!._id, status: "executing" }, { $set: { status, actions } });
  return outcomeOf({ _id: claimed!._id, status, actions });
};

export const rejectRun = async ({
  runId,
  userId,
  authHeader,
}: {
  runId: string;
  userId: string;
  authHeader: string;
}): Promise<ApprovalOutcome> => {
  const run = await loadOwnRun(runId, userId, authHeader);
  const now = new Date();
  if (await expireIfDue(run, now)) throw new AppError(APPROVAL_MESSAGES.expired, 410);
  if (run.status !== "awaiting_approval") refuseUndecidable(run);

  const actions = run.actions.map((a) => ({ ...a, status: a.status === "proposed" ? ("rejected" as const) : a.status }));
  const updated = await AgentRun.findOneAndUpdate(
    { _id: run._id, userId, status: "awaiting_approval" },
    { $set: { status: "rejected", decidedAt: now, actions } },
    { returnDocument: "after" }
  ).lean<IAgentRun>();
  if (!updated) {
    const current = await AgentRun.findById(run._id).lean<IAgentRun>();
    refuseUndecidable(current ?? run);
  }
  return outcomeOf(updated!);
};
