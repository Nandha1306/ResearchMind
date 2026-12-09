import React, { useState } from "react";
import { AlertCircle, Info, Loader2, Play, RotateCcw, Square } from "lucide-react";
import { useWorkspaceStore } from "../store/workspace.store";
import { useAgent } from "../hooks/useAgent";
import { MathMarkdown } from "../components/ui/MathMarkdown";
import { AgentStepFeed } from "../components/agent/AgentStepFeed";
import { AgentApprovalPanel } from "../components/agent/AgentApprovalPanel";
import type { AgentRunStatus } from "../types/agent.types";
import { AgentRunHistory } from "../components/agent/AgentRunHistory";
import { MAX_AGENT_INSTRUCTION_LENGTH } from "../lib/validations/agent.schema";
import { RUN_STATUS_LABELS } from "../utils/agent-stream";

/** A run's status as a highlighter word: pink waits on you, blue is in progress, green is done. */
const runStatusTag = (status: AgentRunStatus): string => {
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

const EXAMPLES = [
  "Find all tasks due this week and summarize them",
  "Which documents discuss our research methods? Summarize the key points with sources.",
  "Create a high-priority task to draft the methods section, due next Friday",
  "Write a literature review note from our indexed papers",
  "Tell #general that the draft is ready for review",
];

/**
 * AI Agent (Phase 5, PR 3). The agent reads the workspace with tools, answers,
 * and may PROPOSE tasks and notes; nothing changes until the user approves.
 */
export const AgentPage: React.FC = () => {
  const { currentWorkspace } = useWorkspaceStore();
  const workspaceId = currentWorkspace?._id;
  const agent = useAgent({ workspaceId });
  const { view, isRunning } = agent;
  const [instruction, setInstruction] = useState("");

  const submit = (event?: React.FormEvent) => {
    event?.preventDefault();
    if (isRunning || !instruction.trim()) return;
    void agent.run(instruction);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const showRun = view !== null;
  const running = isRunning && view !== null && !view.finished;

  const composer = (
    <form onSubmit={submit}>
      <div className="sheet px-5 pt-4 pb-3 focus-within:border-text-primary transition-colors">
        <label htmlFor="agent-instruction" className="label-paper">
          {showRun ? "Give the agent another instruction" : "Instruction for the AI agent"}
        </label>
        <textarea
          id="agent-instruction"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="e.g. Find all tasks due this week and summarize them"
          rows={showRun ? 2 : 3}
          disabled={isRunning}
          maxLength={MAX_AGENT_INSTRUCTION_LENGTH}
          className="mt-2 w-full bg-transparent text-text-primary text-[17px] leading-relaxed placeholder:text-text-muted outline-none resize-none no-scrollbar"
        />
        <div className="flex items-center justify-between gap-3 pt-3 border-t border-border-subtle">
          <span className="text-[12px] text-text-muted">
            <span className="tabular-nums">
              {instruction.length}/{MAX_AGENT_INSTRUCTION_LENGTH}
            </span>{" "}
            · Enter to run, Shift+Enter for a new line
          </span>
          {isRunning ? (
            <button type="button" onClick={agent.stop} className="btn-danger btn-sm">
              <Square className="w-3 h-3 fill-current" aria-hidden="true" />
              Stop
            </button>
          ) : (
            <button type="submit" disabled={!instruction.trim() || !workspaceId} className="btn-ink btn-sm">
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              Run agent
            </button>
          )}
        </div>
      </div>
      {!showRun && (
        <div className="mt-5">
          <p className="text-[12px] font-medium text-text-muted mb-2">Try one of these</p>
          <div className="flex flex-wrap gap-2" aria-label="Example instructions">
            {EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                onClick={() => setInstruction(example)}
                className="text-[13.5px] text-left px-3 py-1.5 rounded-lg border border-border-strong text-text-secondary hover:text-text-primary hover:border-text-secondary hover:bg-bg-surface transition-colors cursor-pointer"
              >
                {example}
              </button>
            ))}
          </div>
        </div>
      )}
    </form>
  );

  return (
    <div className="px-6 md:px-9 pt-10 pb-20 max-w-[1320px] w-full">
      <header className="flex items-end justify-between gap-6 flex-wrap mb-9">
        <div>
          <h1 className="page-title">AI agent</h1>
          <p className="page-lede mt-3">
            Give it a job in plain words about {currentWorkspace?.name || "this workspace"}. It reads your documents,
            notes, tasks and team, then proposes tasks, notes or chat messages. Nothing is changed until you approve it.
          </p>
        </div>
        {showRun && (
          <button
            type="button"
            onClick={() => {
              agent.clear();
              setInstruction("");
            }}
            className="btn-ink"
          >
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
            New run
          </button>
        )}
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-10 items-start">
        <div className="min-w-0 space-y-7">
          {!showRun && composer}

          {view && (
            <section aria-labelledby="agent-run-heading" aria-busy={running} className="space-y-7">
              <div className="sheet px-6 py-5">
                <div className="flex items-start justify-between gap-4">
                  <p className="text-[13.5px] text-text-muted">You asked</p>
                  {running ? (
                    <span className="tag tag-blue shrink-0">
                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                      Running
                    </span>
                  ) : (
                    view.status && (
                      <span className={`${runStatusTag(view.status)} shrink-0`}>
                        {RUN_STATUS_LABELS[view.status] ?? view.status}
                      </span>
                    )
                  )}
                </div>
                <h2
                  id="agent-run-heading"
                  className="mt-1.5 font-display-section text-[26px] leading-[1.15] text-text-primary break-words"
                >
                  {view.instruction}
                </h2>
              </div>

              <div>
                <h3 className="sr-only">Steps</h3>
                <AgentStepFeed steps={view.steps} running={running} />
              </div>

              {view.answer && (
                <div className="sheet px-7 py-6">
                  <h3 className="sr-only">Answer</h3>
                  {/* ARC-002: Markdown with the hardened options (no raw HTML). */}
                  <MathMarkdown content={view.answer} className="prose-read" />
                  {view.limitReached && (
                    <p className="mt-4 flex items-start gap-2 text-[13.5px] text-warning">
                      <Info className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                      The agent reached its step limit, so this answer may be incomplete. A narrower instruction can help.
                    </p>
                  )}
                </div>
              )}

              {view.error && (
                <div
                  role="alert"
                  className="p-4 rounded-[3px] bg-error/10 border-l-[3px] border-error flex items-start gap-2.5 text-text-secondary text-[13.5px]"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-error" aria-hidden="true" />
                  <p>{view.error.message}</p>
                </div>
              )}
            </section>
          )}

          {view?.approval && (
            <AgentApprovalPanel
              key={view.approval.runId}
              approval={view.approval}
              status={view.status}
              finished={view.finished}
              deciding={agent.deciding}
              decisionError={agent.decisionError}
              onApprove={(ids) => void agent.approve(ids)}
              onReject={() => void agent.reject()}
              onExpire={agent.markExpired}
            />
          )}

          {showRun && composer}
        </div>

        <div className="lg:sticky lg:top-20 space-y-6">
          <AgentRunHistory
            runs={agent.runs}
            loading={agent.historyLoading}
            error={agent.historyError}
            activeRunId={view?.runId ?? null}
            hasMore={agent.hasMoreHistory}
            loadingMore={agent.loadingMoreHistory}
            onOpen={(run) => {
              agent.openRun(run);
              setInstruction("");
            }}
            onLoadMore={agent.loadMoreHistory}
          />
          <p className="px-4 py-3.5 rounded-[3px] border border-border-default text-[13.5px] leading-relaxed text-text-secondary">
            <strong className="text-text-primary">What the agent can do.</strong> It reads your documents, notes, tasks
            and team with your own permissions, and proposes tasks, notes or chat messages. Each proposal waits for your
            approval and expires if you don&apos;t decide in time.
          </p>
        </div>
      </div>
    </div>
  );
};
