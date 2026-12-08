import React from "react";
import { Loader2 } from "lucide-react";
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

/** A run's status as a highlighter word: pink waits on you, blue is in progress, green is done. */
const tone = (status: AgentRunStatus): string => {
  switch (status) {
    case "awaiting_approval":
      return "tag tag-pink";
    case "executing":
      return "tag tag-blue";
    case "approved":
    case "completed":
      return "tag tag-green";
    case "failed":
    case "partially_failed":
      return "tag tag-red";
    default:
      return "tag tag-plain";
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
  <aside aria-labelledby="agent-history-heading">
    <h2 id="agent-history-heading" className="section-title mb-3">
      Your agent runs
    </h2>

    {loading ? (
      <p className="flex items-center gap-2 py-4 text-[13.5px] text-text-muted">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        Loading runs…
      </p>
    ) : error ? (
      <p className="py-4 text-[13.5px] text-error">Your runs could not be loaded. Please refresh the page.</p>
    ) : runs.length === 0 ? (
      <div className="py-4 border-t border-border-default space-y-1">
        <p className="text-[13.5px] text-text-secondary">You have no agent runs in this workspace yet.</p>
        <p className="text-[12px] text-text-muted">Only you can see your runs.</p>
      </div>
    ) : (
      <div className="max-h-[calc(100vh-20rem)] overflow-y-auto no-scrollbar">
        <ul className="border-t border-border-default divide-y divide-border-default">
          {runs.map((run) => {
            const current = activeRunId === run._id;
            return (
              <li key={run._id}>
                <button
                  type="button"
                  onClick={() => onOpen(run)}
                  aria-current={current ? "true" : undefined}
                  className={`w-full text-left py-3 px-2 transition-colors cursor-pointer ${
                    current ? "bg-accent-bg" : "hover:bg-text-primary/[0.04]"
                  }`}
                >
                  <span className="text-[13.5px] font-semibold leading-snug text-text-primary line-clamp-2 break-words">
                    {run.instruction}
                  </span>
                  <span className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px] text-text-muted">
                    <span className={tone(run.status)}>{RUN_STATUS_LABELS[run.status] ?? run.status}</span>
                    <span>
                      {new Date(run.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {hasMore && (
          <button
            type="button"
            onClick={onLoadMore}
            disabled={loadingMore}
            className="mt-2 w-full py-2 link-ink text-[13.5px] disabled:opacity-60"
          >
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
    )}
  </aside>
);
