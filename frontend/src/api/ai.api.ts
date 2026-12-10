import axiosInstance, { API_URL, renewSession } from "./axios";
import type { AISessionHistoryItem } from "../utils/sse";
import type { MeetingSummary, SummarizeMeetingRequest } from "../types/task.types";

export interface AIQueryRequest {
  workspaceId: string;
  query: string;
  topK?: number;
}

export interface VectorSearchResult {
  documentId: string;
  workspaceId: string;
  chunkIndex: number;
  text: string;
  score: number;
  fileType: "pdf" | "docx" | "note";
}

/**
 * POST to an SSE endpoint of the API Gateway with the session cookies and
 * return the stream reader (shared by the AI Researcher, the agent and the
 * literature review). `tooManyMessage` is shown for 429 when the server sends
 * no message.
 */
export const openAuthorizedStream = async (
  path: string,
  body: unknown,
  signal: AbortSignal | undefined,
  tooManyMessage: string
): Promise<ReadableStreamDefaultReader<Uint8Array>> => {
  // httpOnly-cookie sessions: `credentials: "include"` sends them; the page
  // never handles the token itself.
  const send = () =>
    fetch(`${API_URL}${path}`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal,
    });

  const sentAt = Date.now();
  let response = await send();

  // 401: renew the session (shared with axios, P1-A12) and retry once.
  // `sentAt` lets a renewal that already happened elsewhere be reused.
  // renewSession's errors carry the right message: "session expired" only
  // when the session really ended.
  if (response.status === 401) {
    await renewSession(sentAt);
    response = await send();
  }

  if (!response.ok) {
    let errorMessage = `HTTP ${response.status}: Failed to start the AI stream`;
    let serverMessage = "";
    try {
      const errorJson = await response.json();
      if (typeof errorJson.message === "string") serverMessage = errorJson.message;
    } catch {
      // A non-JSON error body: keep the HTTP status message.
    }
    if (serverMessage) errorMessage = serverMessage;

    if (response.status === 401) {
      errorMessage = "Your session has expired. Please sign in again.";
    } else if (response.status === 403) {
      errorMessage = "Access denied. You do not have access to this workspace.";
    } else if (response.status === 429) {
      errorMessage = serverMessage || tooManyMessage;
    }

    throw new Error(errorMessage);
  }

  if (!response.body) {
    throw new Error("ReadableStream not supported by browser/gateway response.");
  }

  return response.body.getReader();
};

/** Initiate an authenticated SSE stream query to the API Gateway. */
export const streamAiQuery = (
  request: AIQueryRequest,
  signal?: AbortSignal
): Promise<ReadableStreamDefaultReader<Uint8Array>> =>
  openAuthorizedStream(
    "/ai/query",
    request,
    signal,
    "Too many requests. Please wait a moment before asking another question."
  );

/** Retrieve recent MongoDB AI Q&A sessions for the active workspace. */
export const fetchWorkspaceSessions = async (
  workspaceId: string
): Promise<AISessionHistoryItem[]> => {
  const response = await axiosInstance.get(`/ai/sessions/workspace/${workspaceId}`);
  return response.data.data || [];
};

/** Perform pure vector search (Retrieval Debug Endpoint). */
export const searchWorkspaceVectors = async (
  request: AIQueryRequest
): Promise<VectorSearchResult[]> => {
  const response = await axiosInstance.post("/ai/search", request);
  return response.data.data || [];
};

/** Summarize raw meeting notes into structured summary and action items using Grok LLM. */
export const summarizeMeeting = async (
  request: SummarizeMeetingRequest
): Promise<MeetingSummary> => {
  const response = await axiosInstance.post("/ai/summarize-meeting", request);
  return response.data.data;
};
