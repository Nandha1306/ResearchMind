import React from "react";
import { ChevronRight, History, Loader2 } from "lucide-react";
import type { AgentRunRecord, AgentRunStatus } from "../../types/agent.types";
import { RUN_STATUS_LABELS } from "../../utils/agent-stream";

interface AgentRunHistoryProps {
  runs: AgentRunRecord[];
  loading: boolean;
  error: Error | null;
  activeRunId: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onOpen: (run: AgentRunRecord) => void;
  onLoadMore: () => void;
}

const tone = (status: AgentRunStatus): string => {
  switch (status) {
    case "awaiting_approval":
      return "text-accent-primary bg-accent-bg border-accent-primary/30";
    case "approved":
    case "completed":
      return "text-success bg-success/10 border-success/30";
    case "failed":
    case "partially_failed":
      return "text-error bg-error/10 border-error/30";
    default:
      return "text-text-muted bg-bg-elevated border-border-subtle";
  }
};

/** The user's own agent runs in this workspace (private, like the Q&A history). */
export const AgentRunHistory: React.FC<AgentRunHistoryProps> = ({
  runs,
  loading,
  error,
  activeRunId,
  hasMore,
  loadingMore,
  onOpen,
  onLoadMore,
}) => (
  <aside
    aria-labelledby="agent-history-heading"
    className="bg-bg-surface border border-border-default rounded-xl p-4 space-y-4 shadow-sm lg:sticky lg:top-20"
  >
    <div className="flex items-center gap-2 border-b border-border-subtle pb-3">
      <History className="w-4 h-4 text-accent-primary" aria-hidden="true" />
      <h2 id="agent-history-heading" className="text-sm font-bold text-text-primary">
        Your agent runs
      </h2>
    </div>

    {loading ? (
      <div className="py-8 flex flex-col items-center gap-2 text-text-secondary">
        <Loader2 className="w-5 h-5 animate-spin text-accent-primary" aria-hidden="true" />
        <span className="text-[11px]">Loading runs…</span>
      </div>
    ) : error ? (
      <p className="py-6 text-center text-[12px] text-error">Your runs could not be loaded. Please refresh the page.</p>
    ) : runs.length === 0 ? (
      <div className="py-8 text-center space-y-1">
        <p className="text-[12px] text-text-secondary">You have no agent runs in this workspace yet.</p>
        <p className="text-[11px] text-text-muted">Only you can see your runs.</p>
      </div>
    ) : (
      <div className="space-y-2.5 max-h-[calc(100vh-16rem)] overflow-y-auto no-scrollbar pr-1">
        <ul className="space-y-2.5">
          {runs.map((run) => (
            <li key={run._id}>
              <button
                type="button"
                onClick={() => onOpen(run)}
                aria-current={activeRunId === run._id ? "true" : undefined}
                className={`w-full p-3 rounded-lg border text-left transition-all cursor-pointer group ${
                  activeRunId === run._id
                    ? "bg-accent-bg border-accent-primary"
                    : "bg-bg-elevated hover:bg-bg-elevated/80 border-border-subtle"
                }`}
              >
                <span className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-[12px] font-semibold truncate text-text-primary group-hover:text-accent-primary">
                    {run.instruction}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-text-muted shrink-0" aria-hidden="true" />
                </span>
                <span className="flex items-center justify-between gap-2 text-[10px] text-text-muted">
                  <span className={`px-1.5 py-0.5 rounded border font-semibold ${tone(run.status)}`}>
                    {RUN_STATUS_LABELS[run.status] ?? run.status}
                  </span>
                  <span>
                    {new Date(run.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {hasMore && (
          <button
            type="button"
            onClick={onLoadMore}
            disabled={loadingMore}
            className="w-full py-2 text-[12px] font-semibold text-accent-primary hover:underline disabled:opacity-60 cursor-pointer"
          >
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
    )}
  </aside>
);
