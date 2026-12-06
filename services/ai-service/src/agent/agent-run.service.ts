import { AgentRun, type IAgentAction, type IAgentStep, type AgentRunStatus } from "../models/AgentRun";
import { describeErrorForLog } from "../../../../packages/shared/errors/safe-error";
import { afterCursor, pageSort, toPage, type ListPageRequest } from "../../../../packages/shared/http/list-page";

export interface SaveAgentRunInput {
  workspaceId: string;
  userId: string;
  instruction: string;
  answer: string;
  status: AgentRunStatus;
  errorCode: string | null;
  steps: IAgentStep[];
  actions: IAgentAction[];
  expiresAt: Date | null;
  rounds: number;
  aiModel: string;
  durationMs: number;
}

/** Store a finished run. A storage failure is logged; the user still has the answer. */
export const saveAgentRun = async (input: SaveAgentRunInput): Promise<string | null> => {
  try {
    const run = await AgentRun.create(input);
    return run._id.toString();
  } catch (error) {
    console.error("[ai-service] Failed to save agent run:", describeErrorForLog(error));
    return null;
  }
};

/** Default and maximum page size of the agent run history. */
export const AGENT_RUN_PAGE_DEFAULT = 20;
export const AGENT_RUN_PAGE_MAX = 100;

/**
 * Fields the history never returns: the stored action arguments (a proposed
 * note carries up to 50,000 characters; the preview describes the change), and
 * the owner id (the history is the caller's own).
 */
export const AGENT_RUN_LIST_PROJECTION = "-actions.args -userId -__v";

/**
 * A stored run as the history shows it (Phase 5, PR 3). A run still awaiting
 * approval after `expiresAt` is reported as expired, with its proposed actions:
 * it can no longer be approved (approval would answer 410 and store the same),
 * so the list must not offer it. Nothing is written here.
 *
 * Every step has an `input` object: MongoDB drops empty objects when storing
 * (Mongoose `minimize`), so a tool called without arguments came back without
 * one, and the page crashed opening such a run.
 */
export const toClientAgentRun = <T extends Record<string, any>>(run: T, now: Date = new Date()): T => {
  const withInputs = Array.isArray(run.steps)
    ? { ...run, steps: run.steps.map((step: Record<string, any>) => ({ ...step, input: step.input ?? {} })) }
    : run;
  const overdue =
    run.status === "awaiting_approval" && run.expiresAt != null && new Date(run.expiresAt).getTime() <= now.getTime();
  if (!overdue) return withInputs;
  return {
    ...withInputs,
    status: "expired",
    actions: (run.actions ?? []).map((action: Record<string, any>) =>
      action.status === "proposed" ? { ...action, status: "expired" } : action
    ),
  };
};

/** The caller's own agent runs in a workspace, newest first, cursor-paged (private, like SEC-023). */
export const getWorkspaceAgentRuns = async (
  workspaceId: string,
  userId: string,
  page: ListPageRequest = { limit: AGENT_RUN_PAGE_DEFAULT, cursor: null }
) => {
  const rows = await AgentRun.find({ workspaceId, userId, ...afterCursor(page.cursor, -1) })
    .select(AGENT_RUN_LIST_PROJECTION)
    .sort(pageSort(-1))
    .limit(page.limit + 1)
    .lean();
  const { data, meta } = toPage(rows as any[], page.limit);
  const now = new Date();
  return { data: data.map((run) => toClientAgentRun(run, now)), meta };
};
