import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ListChecks,
  Loader2,
  MessagesSquare,
  NotebookPen,
  XCircle,
} from "lucide-react";
import type { AgentActionType, AgentRunStatus } from "../../types/agent.types";
import {
  ACTION_STATUS_LABELS,
  approvalMsLeft,
  formatCountdown,
  type AgentApproval,
} from "../../utils/agent-stream";

const ACTION_KINDS: Record<AgentActionType, { icon: React.ElementType; label: string; done: string; link: string }> = {
  create_task: { icon: ListChecks, label: "Task", done: "Created. Open the task board", link: "/dashboard/tasks" },
  create_document: { icon: NotebookPen, label: "Note", done: "Saved. Open documents", link: "/dashboard/documents" },
  post_channel_message: { icon: MessagesSquare, label: "Chat message", done: "Posted. Open Team Chat", link: "/dashboard/chat" },
};

interface AgentApprovalPanelProps {
  approval: AgentApproval;
  status: AgentRunStatus | null;
  /** The run has finished streaming (proposals cannot be decided mid-run). */
  finished: boolean;
  deciding: "approve" | "reject" | null;
  decisionError: string | null;
  onApprove: (actionIds?: string[]) => void;
  onReject: () => void;
  /** Called once when the approval deadline passes. */
  onExpire: () => void;
}

/** The status word on a slip: pink waits on you, green is done, red failed, plain for the rest. */
const statusTag: Record<string, string> = {
  proposed: "tag tag-pink",
  done: "tag tag-green",
  failed: "tag tag-red",
  rejected: "tag tag-plain",
  expired: "tag tag-plain",
};

/** The slip's left edge, in the same colour as its status. */
const slipEdge: Record<string, string> = {
  proposed: "border-l-hl-pink",
  done: "border-l-hl-green",
  failed: "border-l-error",
  rejected: "border-l-border-strong opacity-60",
  expired: "border-l-border-strong opacity-60",
};

/**
 * Changes the agent proposed. Nothing has been changed yet: the user picks
 * which to apply before the deadline (docs/reference/api.md §5b).
 */
export const AgentApprovalPanel: React.FC<AgentApprovalPanelProps> = ({
  approval,
  status,
  finished,
  deciding,
  decisionError,
  onApprove,
  onReject,
  onExpire,
}) => {
  const proposedIds = useMemo(
    () => approval.actions.filter((a) => a.status === "proposed").map((a) => a.actionId),
    [approval.actions]
  );
  // All proposals start selected. The parent keys this panel by run id, so a
  // different run starts with a fresh selection.
  const [selected, setSelected] = useState<Set<string>>(() => new Set(proposedIds));

  const open = finished && status === "awaiting_approval" && proposedIds.length > 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open]);
  const msLeft = approvalMsLeft(approval, now);
  const expiredNow = open && msLeft <= 0;
  useEffect(() => {
    if (expiredNow) onExpire();
  }, [expiredNow, onExpire]);
  const canDecide = open && msLeft > 0;

  const chosen = proposedIds.filter((id) => selected.has(id));
  const toggle = (actionId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(actionId)) next.delete(actionId);
      else next.add(actionId);
      return next;
    });

  return (
    <section aria-labelledby="agent-approval-heading" className="space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="agent-approval-heading" className="section-title">
          {/* Pink: these proposals are waiting on you. */}
          {canDecide ? <span className="hl hl-pink">Review proposed changes</span> : "Proposed changes"}
        </h3>
        {canDecide && (
          <span className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-text-primary" aria-live="off">
            <Clock className="w-4 h-4" aria-hidden="true" />
            Expires in <span className="font-display-section text-[19px] tabular-nums">{formatCountdown(msLeft)}</span>
          </span>
        )}
      </div>

      {canDecide && (
        <p className="text-[13.5px] text-text-secondary">
          Nothing has been changed yet. Choose the changes to apply; they are made with your own permissions.
        </p>
      )}

      <ul className="space-y-3">
        {approval.actions.map((action) => {
          const kind = ACTION_KINDS[action.type] ?? ACTION_KINDS.create_task;
          const Icon = kind.icon;
          const selectable = canDecide && action.status === "proposed";
          const inputId = `agent-action-${approval.runId}-${action.actionId}`;
          return (
            <li
              key={action.actionId}
              className={`bg-bg-surface shadow-sheet rounded-[2px] border-l-[6px] pl-4 pr-5 py-4 ${slipEdge[action.status] ?? "border-l-border-strong"}`}
            >
              <div className="flex items-start gap-3.5">
                {selectable ? (
                  <input
                    id={inputId}
                    type="checkbox"
                    className="mt-1 w-4 h-4 accent-[var(--color-accent-primary)] cursor-pointer shrink-0"
                    checked={selected.has(action.actionId)}
                    onChange={() => toggle(action.actionId)}
                    disabled={deciding !== null}
                  />
                ) : (
                  <Icon className="mt-0.5 w-4 h-4 text-text-muted shrink-0" aria-hidden="true" />
                )}
                <label
                  htmlFor={selectable ? inputId : undefined}
                  className={`min-w-0 flex-1 ${selectable ? "cursor-pointer" : ""}`}
                >
                  <span className="flex items-center gap-2 text-[12px] font-semibold text-text-muted">
                    {kind.label}
                    <span className={statusTag[action.status] ?? "tag tag-plain"}>{ACTION_STATUS_LABELS[action.status]}</span>
                  </span>
                  <span className="block mt-1 font-read text-[15px] text-text-primary leading-snug break-words">
                    {action.preview}
                  </span>
                </label>
              </div>

              {action.warnings.length > 0 && action.status === "proposed" && (
                <ul className="mt-2.5 ml-[30px] space-y-1">
                  {action.warnings.map((warning) => (
                    <li key={warning} className="flex items-start gap-1.5 text-[13px] text-warning">
                      <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                      <span>{warning}</span>
                    </li>
                  ))}
                </ul>
              )}

              {action.status === "done" && (
                <p className="mt-2.5 ml-[30px] flex items-center gap-1.5 text-[13px] text-success">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <Link to={kind.link} className="link-ink text-[13px]">
                    {kind.done}
                  </Link>
                </p>
              )}
              {action.status === "failed" && action.error && (
                <p className="mt-2.5 ml-[30px] flex items-start gap-1.5 text-[13px] text-error">
                  <XCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{action.error}</span>
                </p>
              )}
            </li>
          );
        })}
      </ul>

      {decisionError && (
        <p role="alert" className="text-[13.5px] text-text-secondary bg-error/10 border-l-[3px] border-error rounded-[3px] px-3.5 py-2.5">
          {decisionError}
        </p>
      )}

      {canDecide ? (
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => onApprove(chosen.length === proposedIds.length ? undefined : chosen)}
            disabled={deciding !== null || chosen.length === 0}
            className="btn-ink"
          >
            {deciding === "approve" && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {chosen.length === proposedIds.length ? "Approve all" : `Approve selected (${chosen.length})`}
          </button>
          <button type="button" onClick={onReject} disabled={deciding !== null} className="btn-quiet">
            {deciding === "reject" && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            Reject all
          </button>
        </div>
      ) : (
        status === "expired" && (
          <p className="text-[13.5px] text-text-muted">
            These proposals expired before a decision, so nothing was changed. Run the instruction again to get new ones.
          </p>
        )
      )}
    </section>
  );
};
