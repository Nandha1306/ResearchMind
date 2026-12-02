import { useCallback, useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { approveAgentRun, fetchAgentRuns, rejectAgentRun, streamAgentRun } from "../api/agent.api";
import type { AgentRunPage, AgentRunRecord } from "../types/agent.types";
import { agentInstructionError } from "../lib/validations/agent.schema";
import {
  AGENT_INCOMPLETE_MESSAGE,
  AGENT_STOPPED_MESSAGE,
  applyAgentEvent,
  applyDecision,
  emptyRunView,
  expireApproval,
  readAgentStream,
  viewFromRecord,
  type AgentRunView,
} from "../utils/agent-stream";

type ApiError = { response?: { status?: number; data?: { message?: unknown } }; message?: string };

const messageOf = (err: unknown, fallback: string): string => {
  const e = err as ApiError;
  const server = e?.response?.data?.message;
  return typeof server === "string" && server ? server : e?.message || fallback;
};

/**
 * The AI agent (Phase 5, PR 3): one live run at a time, the user's own run
 * history, and approving or rejecting proposed changes. The state logic lives
 * in utils/agent-stream.ts (pure, unit-tested); this hook wires it to the API.
 */
export const useAgent = ({ workspaceId }: { workspaceId: string | undefined }) => {
  const queryClient = useQueryClient();
  const [view, setView] = useState<AgentRunView | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [deciding, setDeciding] = useState<"approve" | "reject" | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const history = useInfiniteQuery<AgentRunPage, Error, { pages: AgentRunPage[] }, (string | undefined)[], string | null>({
    queryKey: ["agent-runs", workspaceId],
    queryFn: ({ pageParam }) => fetchAgentRuns(workspaceId as string, pageParam),
    initialPageParam: null,
    getNextPageParam: (last) => (last.meta?.hasMore && last.meta.nextCursor ? last.meta.nextCursor : undefined),
    enabled: Boolean(workspaceId),
    staleTime: 1000 * 30,
  });
  const runs: AgentRunRecord[] = history.data?.pages.flatMap((page) => page.data) ?? [];

  const refreshHistory = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["agent-runs", workspaceId] });
  }, [queryClient, workspaceId]);

  // A different workspace: drop the current run (not on mount, see useAiQuery).
  const lastWorkspaceIdRef = useRef(workspaceId);
  useEffect(() => {
    if (lastWorkspaceIdRef.current === workspaceId) return;
    lastWorkspaceIdRef.current = workspaceId;
    abortRef.current?.abort();
    abortRef.current = null;
    setView(null);
    setIsRunning(false);
    setDecisionError(null);
  }, [workspaceId]);

  // Leaving the page stops a run in progress (the server then stores nothing).
  useEffect(() => () => abortRef.current?.abort(), []);

  const run = useCallback(
    async (instruction: string) => {
      const invalid = agentInstructionError(instruction);
      if (invalid || !workspaceId) {
        setView({ ...emptyRunView(instruction), finished: true, error: { code: "INVALID", message: invalid ?? "Please select a workspace." } });
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const isCurrent = () => abortRef.current === controller && !controller.signal.aborted;

      const trimmed = instruction.trim();
      setView(emptyRunView(trimmed));
      setDecisionError(null);
      setIsRunning(true);
      try {
        const reader = await streamAgentRun({ workspaceId, instruction: trimmed }, controller.signal);
        const outcome = await readAgentStream(
          reader,
          (event) => {
            if (isCurrent()) setView((current) => (current ? applyAgentEvent(current, event) : current));
          },
          isCurrent
        );
        if (!outcome || !isCurrent()) return;
        if (outcome.kind === "incomplete") {
          setView((current) =>
            current
              ? { ...current, finished: true, error: current.error ?? { code: "INCOMPLETE", message: AGENT_INCOMPLETE_MESSAGE } }
              : current
          );
        }
        refreshHistory();
      } catch (err) {
        if (!isCurrent()) return;
        setView((current) =>
          current
            ? { ...current, finished: true, error: { code: "REQUEST_FAILED", message: messageOf(err, "The agent could not be started. Please try again.") } }
            : current
        );
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsRunning(false);
        }
      }
    },
    [workspaceId, refreshHistory]
  );

  const stop = useCallback(() => {
    if (!abortRef.current) return;
    abortRef.current.abort();
    abortRef.current = null;
    setIsRunning(false);
    setView((current) =>
      current && !current.finished
        ? { ...current, finished: true, error: { code: "STOPPED", message: AGENT_STOPPED_MESSAGE } }
        : current
    );
  }, []);

  const openRun = useCallback(
    (record: AgentRunRecord) => {
      stop();
      setDecisionError(null);
      setView(viewFromRecord(record));
    },
    [stop]
  );

  const clear = useCallback(() => {
    stop();
    setDecisionError(null);
    setView(null);
  }, [stop]);

  /** Locally mark the proposals expired once the deadline passes (the server would answer 410). */
  const markExpired = useCallback(() => {
    setView((current) => (current ? expireApproval(current) : current));
  }, []);

  const decide = useCallback(
    async (kind: "approve" | "reject", actionIds?: string[]) => {
      const runId = view?.approval?.runId;
      if (!runId || deciding) return;
      setDeciding(kind);
      setDecisionError(null);
      try {
        const result = kind === "approve" ? await approveAgentRun(runId, actionIds) : await rejectAgentRun(runId);
        setView((current) => (current ? applyDecision(current, result) : current));
        if (result.actions.some((a) => a.type === "create_document" && a.status === "done")) {
          void queryClient.invalidateQueries({ queryKey: ["documents", workspaceId] });
        }
      } catch (err) {
        const status = (err as ApiError)?.response?.status;
        if (status === 410) setView((current) => (current ? expireApproval(current) : current));
        setDecisionError(
          messageOf(err, kind === "approve" ? "The changes could not be applied. Please try again." : "The changes could not be rejected. Please try again.")
        );
      } finally {
        setDeciding(null);
        refreshHistory();
      }
    },
    [view?.approval?.runId, deciding, queryClient, workspaceId, refreshHistory]
  );

  return {
    view,
    isRunning,
    run,
    stop,
    openRun,
    clear,
    markExpired,
    approve: (actionIds?: string[]) => decide("approve", actionIds),
    reject: () => decide("reject"),
    deciding,
    decisionError,
    runs,
    historyLoading: history.isLoading,
    historyError: history.error,
    hasMoreHistory: Boolean(history.hasNextPage),
    loadMoreHistory: () => void history.fetchNextPage(),
    loadingMoreHistory: history.isFetchingNextPage,
  };
};
