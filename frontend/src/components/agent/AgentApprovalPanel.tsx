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
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { Button } from "../ui/button";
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

const statusTone: Record<string, string> = {
  proposed: "bg-accent-bg text-accent-primary border-accent-primary/30",
  done: "bg-success/10 text-success border-success/30",
  failed: "bg-error/10 text-error border-error/30",
  rejected: "bg-bg-elevated text-text-secondary border-border-subtle",
  expired: "bg-bg-elevated text-text-muted border-border-subtle",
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
    <section
      aria-labelledby="agent-approval-heading"
      className="bg-bg-surface border border-accent-primary/30 rounded-xl p-5 space-y-4 shadow-sm"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-border-subtle pb-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-accent-primary" aria-hidden="true" />
          <h3 id="agent-approval-heading" className="text-sm font-bold text-text-primary">
            {canDecide ? "Review proposed changes" : "Proposed changes"}
          </h3>
        </div>
        {canDecide && (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-text-secondary" aria-live="off">
            <Clock className="w-3.5 h-3.5" aria-hidden="true" />
            Expires in <span className="font-mono text-text-primary">{formatCountdown(msLeft)}</span>
          </span>
        )}
      </div>

      {canDecide && (
        <p className="text-[12px] text-text-secondary">
          Nothing has been changed yet. Choose the changes to apply; they are made with your own permissions.
        </p>
      )}

      <ul className="space-y-2.5">
        {approval.actions.map((action) => {
          const kind = ACTION_KINDS[action.type] ?? ACTION_KINDS.create_task;
          const Icon = kind.icon;
          const selectable = canDecide && action.status === "proposed";
          const inputId = `agent-action-${approval.runId}-${action.actionId}`;
          return (
            <li key={action.actionId} className="p-3 rounded-lg bg-bg-elevated border border-border-subtle space-y-2">
              <div className="flex items-start gap-3">
                {selectable ? (
                  <input
                    id={inputId}
                    type="checkbox"
                    className="mt-1 w-4 h-4 accent-[var(--color-accent-primary)] cursor-pointer"
                    checked={selected.has(action.actionId)}
                    onChange={() => toggle(action.actionId)}
                    disabled={deciding !== null}
                  />
                ) : (
                  <Icon className="mt-0.5 w-4 h-4 text-text-muted shrink-0" aria-hidden="true" />
                )}
                <label
                  htmlFor={selectable ? inputId : undefined}
                  className={`min-w-0 flex-1 space-y-1 ${selectable ? "cursor-pointer" : ""}`}
                >
                  <span className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                    {kind.label}
                    <span className={`px-1.5 py-0.5 rounded border normal-case tracking-normal ${statusTone[action.status] ?? ""}`}>
                      {ACTION_STATUS_LABELS[action.status]}
                    </span>
                  </span>
                  <span className="block text-[12.5px] text-text-primary leading-snug break-words">{action.preview}</span>
                </label>
              </div>

              {action.warnings.length > 0 && action.status === "proposed" && (
                <ul className="ml-7 space-y-1">
                  {action.warnings.map((warning) => (
                    <li key={warning} className="flex items-start gap-1.5 text-[11.5px] text-warning">
                      <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                      <span>{warning}</span>
                    </li>
                  ))}
                </ul>
              )}

              {action.status === "done" && (
                <p className="ml-7 flex items-center gap-1.5 text-[11.5px] text-success">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <Link to={kind.link} className="underline hover:opacity-80">
                    {kind.done}
                  </Link>
                </p>
              )}
              {action.status === "failed" && action.error && (
                <p className="ml-7 flex items-start gap-1.5 text-[11.5px] text-error">
                  <XCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{action.error}</span>
                </p>
              )}
            </li>
          );
        })}
      </ul>

      {decisionError && (
        <p role="alert" className="text-[12px] text-error bg-error/10 border border-error/30 rounded-lg px-3 py-2">
          {decisionError}
        </p>
      )}

      {canDecide ? (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={onReject}
            disabled={deciding !== null}
            className="h-8 px-3 text-[12px] rounded-lg"
          >
            {deciding === "reject" && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            Reject all
          </Button>
          <Button
            type="button"
            onClick={() => onApprove(chosen.length === proposedIds.length ? undefined : chosen)}
            disabled={deciding !== null || chosen.length === 0}
            className="bg-accent-primary hover:bg-accent-hover text-white h-8 px-4 text-[12px] rounded-lg font-semibold"
          >
            {deciding === "approve" && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {chosen.length === proposedIds.length ? "Approve all" : `Approve selected (${chosen.length})`}
          </Button>
        </div>
      ) : (
        status === "expired" && (
          <p className="text-[12px] text-text-muted">
            These proposals expired before a decision, so nothing was changed. Run the instruction again to get new ones.
          </p>
        )
      )}
    </section>
  );
};
