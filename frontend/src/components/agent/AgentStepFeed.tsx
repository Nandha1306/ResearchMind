import React from "react";
import { CheckCircle2, Loader2, XCircle, Wrench } from "lucide-react";
import type { AgentStep } from "../../types/agent.types";
import { describeStepInput, toolLabel } from "../../utils/agent-stream";

interface AgentStepFeedProps {
  steps: AgentStep[];
  /** The run is still going: show a "thinking" row after the last step. */
  running: boolean;
}

/** The agent's tool calls, in order: what it looked at and what it proposed. */
export const AgentStepFeed: React.FC<AgentStepFeedProps> = ({ steps, running }) => {
  if (steps.length === 0 && !running) {
    return <p className="text-[12px] text-text-muted">No tools were used in this run.</p>;
  }

  return (
    <ol className="space-y-2" aria-label="Agent steps">
      {steps.map((step) => {
        const inputs = describeStepInput(step.input);
        return (
          <li
            key={step.index}
            className="flex items-start gap-3 p-3 rounded-lg bg-bg-elevated border border-border-subtle"
          >
            <span className="mt-0.5 shrink-0" aria-hidden="true">
              {step.ok === null ? (
                <Loader2 className="w-4 h-4 animate-spin text-accent-primary" />
              ) : step.ok ? (
                <CheckCircle2 className="w-4 h-4 text-success" />
              ) : (
                <XCircle className="w-4 h-4 text-error" />
              )}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-text-primary">
                  {toolLabel(step.tool)}
                  <span className="sr-only">
                    {step.ok === null ? " (running)" : step.ok ? " (succeeded)" : " (failed)"}
                  </span>
                </span>
                {step.durationMs !== null && (
                  <span className="text-[10.5px] font-mono text-text-muted shrink-0">
                    {(step.durationMs / 1000).toFixed(1)} s
                  </span>
                )}
              </div>
              {inputs.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {inputs.map((text) => (
                    <span
                      key={text}
                      className="text-[10.5px] px-1.5 py-0.5 rounded bg-bg-surface border border-border-subtle text-text-secondary break-all"
                    >
                      {text}
                    </span>
                  ))}
                </div>
              )}
              {step.summary && (
                <p className={`text-[12px] leading-snug ${step.ok === false ? "text-error" : "text-text-secondary"}`}>
                  {step.summary}
                </p>
              )}
            </div>
          </li>
        );
      })}
      {running && (
        <li className="flex items-center gap-3 p-3 rounded-lg border border-dashed border-border-subtle text-[12px] text-text-muted">
          <Wrench className="w-4 h-4 text-accent-primary animate-pulse" aria-hidden="true" />
          <span>Working on it…</span>
        </li>
      )}
    </ol>
  );
};
