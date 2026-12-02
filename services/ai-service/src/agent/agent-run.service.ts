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

/** The caller's own agent runs in a workspace, newest first, cursor-paged (private, like SEC-023). */
export const getWorkspaceAgentRuns = async (
  workspaceId: string,
  userId: string,
  page: ListPageRequest = { limit: AGENT_RUN_PAGE_DEFAULT, cursor: null }
) => {
  const rows = await AgentRun.find({ workspaceId, userId, ...afterCursor(page.cursor, -1) })
    .sort(pageSort(-1))
    .limit(page.limit + 1)
    .lean();
  return toPage(rows as any[], page.limit);
};
