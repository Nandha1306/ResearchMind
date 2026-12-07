import React, { useState } from "react";
import { AlertCircle, Bot, Info, Loader2, Play, RotateCcw, Sparkles, Square } from "lucide-react";
import { useWorkspaceStore } from "../store/workspace.store";
import { useAgent } from "../hooks/useAgent";
import { Button } from "../components/ui/button";
import { MathMarkdown } from "../components/ui/MathMarkdown";
import { AgentStepFeed } from "../components/agent/AgentStepFeed";
import { AgentApprovalPanel } from "../components/agent/AgentApprovalPanel";
import { AgentRunHistory } from "../components/agent/AgentRunHistory";
import { MAX_AGENT_INSTRUCTION_LENGTH } from "../lib/validations/agent.schema";
import { RUN_STATUS_LABELS } from "../utils/agent-stream";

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

  return (
    <div className="p-4 sm:p-6 space-y-6 max-w-7xl mx-auto w-full min-h-[calc(100vh-3.5rem)] flex flex-col">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-border-default pb-5">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-accent-bg text-accent-primary text-[10px] font-bold border border-accent-primary/20 select-none">
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Tools · proposals you approve</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-text-primary tracking-tight">AI Agent</h1>
          <p className="text-[13px] text-text-secondary">
            Give an instruction about{" "}
            <strong className="text-text-primary">{currentWorkspace?.name || "this workspace"}</strong>. The agent
            reads your documents, notes, tasks and team, and proposes tasks, notes or chat messages for you to approve.
          </p>
        </div>
        {showRun && (
          <Button
            onClick={() => {
              agent.clear();
              setInstruction("");
            }}
            variant="outline"
            className="text-[12px] h-9 px-3 rounded-lg self-start sm:self-auto"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            New run
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 flex-1 items-start">
        <div className="lg:col-span-8 space-y-6">
          <form onSubmit={submit} className="space-y-3">
            <div className="bg-bg-surface border border-border-default focus-within:border-accent-primary rounded-xl p-3 shadow-sm transition-all">
              <label htmlFor="agent-instruction" className="sr-only">
                Instruction for the AI agent
              </label>
              <textarea
                id="agent-instruction"
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="e.g. Find all tasks due this week and summarize them"
                rows={3}
                disabled={isRunning}
                maxLength={MAX_AGENT_INSTRUCTION_LENGTH}
                className="w-full bg-transparent text-text-primary text-[13.5px] placeholder:text-text-muted outline-none resize-none no-scrollbar"
              />
              <div className="flex items-center justify-between pt-2 border-t border-border-subtle mt-1 gap-2">
                <span className="text-[11px] text-text-muted">
                  {instruction.length}/{MAX_AGENT_INSTRUCTION_LENGTH} · Enter to run, Shift+Enter for a new line
                </span>
                {isRunning ? (
                  <Button
                    type="button"
                    onClick={agent.stop}
                    className="bg-destructive/10 hover:bg-destructive/20 text-destructive border border-destructive/30 text-[12px] h-8 px-3 rounded-lg font-semibold"
                  >
                    <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                    Stop
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    disabled={!instruction.trim() || !workspaceId}
                    className="bg-accent-primary hover:bg-accent-hover disabled:bg-bg-elevated disabled:text-text-muted text-white text-[12px] h-8 px-4 rounded-lg font-semibold"
                  >
                    Run agent
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </div>
            {!showRun && (
              <div className="flex flex-wrap gap-2" aria-label="Example instructions">
                {EXAMPLES.map((example) => (
                  <button
                    key={example}
                    type="button"
                    onClick={() => setInstruction(example)}
                    className="text-[11.5px] px-2.5 py-1 rounded-full bg-bg-elevated border border-border-subtle text-text-secondary hover:text-text-primary hover:border-accent-primary/40 cursor-pointer"
                  >
                    {example}
                  </button>
                ))}
              </div>
            )}
          </form>

          {view && (
            <section
              aria-labelledby="agent-run-heading"
              aria-busy={running}
              className="bg-bg-surface border border-border-default rounded-xl p-5 space-y-5 shadow-sm"
            >
              <div className="flex items-start justify-between gap-3 border-b border-border-subtle pb-3">
                <div className="flex items-start gap-2 min-w-0">
                  <Bot className="w-4 h-4 mt-0.5 text-accent-primary shrink-0" aria-hidden="true" />
                  <h2 id="agent-run-heading" className="text-sm font-semibold text-text-primary break-words">
                    {view.instruction}
                  </h2>
                </div>
                {running ? (
                  <span className="flex items-center gap-1.5 text-[11px] text-accent-primary shrink-0">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    Running
                  </span>
                ) : (
                  view.status && (
                    <span className="text-[11px] text-text-muted shrink-0">{RUN_STATUS_LABELS[view.status] ?? view.status}</span>
                  )
                )}
              </div>

              <div className="space-y-2">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Steps</h3>
                <AgentStepFeed steps={view.steps} running={running} />
              </div>

              {view.answer && (
                <div className="space-y-2 border-t border-border-subtle pt-4">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Answer</h3>
                  {/* ARC-002: Markdown with the hardened options (no raw HTML). */}
                  <MathMarkdown content={view.answer} className="text-[13.5px]" />
                  {view.limitReached && (
                    <p className="flex items-start gap-2 text-[12px] text-warning">
                      <Info className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                      The agent reached its step limit, so this answer may be incomplete. A narrower instruction can help.
                    </p>
                  )}
                </div>
              )}

              {view.error && (
                <div
                  role="alert"
                  className="p-3.5 rounded-lg bg-destructive/10 border border-destructive/30 flex items-start gap-2.5 text-destructive text-[12.5px]"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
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
        </div>

        <div className="lg:col-span-4">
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
        </div>
      </div>
    </div>
  );
};
