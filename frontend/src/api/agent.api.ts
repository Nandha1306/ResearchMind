import axiosInstance from "./axios";
import { openAuthorizedStream } from "./ai.api";
import type { AgentDecisionResult, AgentRunPage } from "../types/agent.types";

export interface AgentRunRequest {
  workspaceId: string;
  instruction: string;
}

/** Start an agent run: the reader yields the SSE events of docs/reference/api.md §5a. */
export const streamAgentRun = (
  request: AgentRunRequest,
  signal?: AbortSignal
): Promise<ReadableStreamDefaultReader<Uint8Array>> =>
  openAuthorizedStream("/ai/agent", request, signal, "You've reached the hourly limit for AI agent runs. Please try again later.");

/** The caller's own runs in a workspace, newest first. */
export const fetchAgentRuns = async (
  workspaceId: string,
  cursor: string | null,
  limit = 20
): Promise<AgentRunPage> => {
  const response = await axiosInstance.get(`/ai/agent/runs/workspace/${workspaceId}`, {
    params: { limit, ...(cursor ? { cursor } : {}) },
  });
  return { data: response.data.data ?? [], meta: response.data.meta };
};

/** Perform a run's proposed changes: all of them, or only `actionIds` (the rest are rejected). */
export const approveAgentRun = async (runId: string, actionIds?: string[]): Promise<AgentDecisionResult> => {
  const response = await axiosInstance.post(`/ai/agent/runs/${runId}/approve`, actionIds ? { actionIds } : {});
  return response.data.data;
};

/** Discard a run's proposed changes. */
export const rejectAgentRun = async (runId: string): Promise<AgentDecisionResult> => {
  const response = await axiosInstance.post(`/ai/agent/runs/${runId}/reject`, {});
  return response.data.data;
};
