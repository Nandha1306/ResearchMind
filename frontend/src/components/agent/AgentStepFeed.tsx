import React from "react";
import type { AgentStep } from "../../types/agent.types";
import { describeStepInput, toolLabel } from "../../utils/agent-stream";

interface AgentStepFeedProps {
  steps: AgentStep[];
  /** The run is still going: show a "thinking" row after the last step. */
  running: boolean;
}

/** The numbered circle on the timeline: ink when done, blue while running, a red outline when it failed. */
const dotTone = (ok: boolean | null): string =>
  ok === null
    ? "bg-hl-blue border-hl-blue text-on-hl"
    : ok
      ? "bg-text-primary border-text-primary text-hl-yellow dark:bg-hl-yellow dark:border-hl-yellow dark:text-on-hl"
      : "bg-bg-base border-error text-error";

/** The agent's tool calls, in order: what it looked at and what it proposed. */
export const AgentStepFeed: React.FC<AgentStepFeedProps> = ({ steps, running }) => {
  if (steps.length === 0 && !running) {
    return <p className="text-[13.5px] text-text-muted">No tools were used in this run.</p>;
  }

  return (
    <ol className="list-none p-0" aria-label="Agent steps">
      {steps.map((step, position) => {
        const inputs = describeStepInput(step.input);
        const last = position === steps.length - 1 && !running;
        return (
          <li key={step.index} className="relative grid grid-cols-[34px_minmax(0,1fr)_auto] gap-x-3.5 pb-5">
            {!last && <span className="absolute left-[13.5px] top-7 bottom-0 w-[1.5px] bg-border-strong" aria-hidden="true" />}
            <span
              className={`relative z-[1] w-7 h-7 rounded-full border-[1.5px] grid place-items-center text-[12px] font-bold tabular-nums ${dotTone(step.ok)}`}
              aria-hidden="true"
            >
              {position + 1}
            </span>
            <div className="min-w-0 pt-[3px]">
              <span className="block text-[15px] font-semibold text-text-primary leading-snug">
                {toolLabel(step.tool)}
                <span className="sr-only">
                  {step.ok === null ? " (running)" : step.ok ? " (succeeded)" : " (failed)"}
                </span>
              </span>
              {inputs.length > 0 && (
                <span className="block mt-0.5 text-[12px] text-text-muted break-words">{inputs.join(" · ")}</span>
              )}
              {step.summary && (
                <p className={`mt-1 text-[13.5px] leading-snug ${step.ok === false ? "text-error" : "text-text-secondary"}`}>
                  {step.summary}
                </p>
              )}
            </div>
            <span className="pt-[5px] text-[12px] text-text-muted tabular-nums">
              {step.durationMs !== null ? `${(step.durationMs / 1000).toFixed(1)} s` : ""}
            </span>
          </li>
        );
      })}
      {running && (
        <li className="relative grid grid-cols-[34px_minmax(0,1fr)] gap-x-3.5">
          <span
            className="w-7 h-7 rounded-full border-[1.5px] border-dashed border-info bg-bg-base grid place-items-center"
            aria-hidden="true"
          >
            <span className="w-2 h-2 rounded-full bg-hl-blue animate-pulse" />
          </span>
          <span className="pt-[5px] text-[13.5px] text-text-muted">Working on it…</span>
        </li>
      )}
    </ol>
  );
};
