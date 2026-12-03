import type {
  AgentAction,
  AgentDecisionResult,
  AgentRunRecord,
  AgentRunStatus,
  AgentStep,
  AgentStreamEvent,
} from "../types/agent.types";

/*
 * AI agent stream (Phase 5, PR 3): parsing POST /api/ai/agent's Server-Sent
 * Events, and the pure state the Agent page renders from them. No React here,
 * so the logic is unit-tested directly (tests/client-agent-stream.test.ts).
 *
 * Protocol (docs/reference/api.md §5a): step / step_result pairs, then answer,
 * then approval_required when changes were proposed, error on failure, and
 * done last. A stream that closes without `done` is incomplete.
 */

export const AGENT_INCOMPLETE_MESSAGE =
  "The connection was lost before the agent finished, so this run is incomplete. Please try again.";
export const AGENT_STOPPED_MESSAGE = "You stopped the agent. Nothing was stored, and nothing will be changed.";

const asString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const asNumber = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** Turn one event name and its JSON payload into a typed event (null: unknown or malformed). */
export const toAgentEvent = (name: string, data: unknown): AgentStreamEvent | null => {
  const d = asRecord(data);
  switch (name) {
    case "step":
      return { type: "step", index: asNumber(d.index), tool: asString(d.tool), input: asRecord(d.input) };
    case "step_result":
      return {
        type: "step_result",
        index: asNumber(d.index),
        ok: d.ok === true,
        summary: asString(d.summary),
        durationMs: asNumber(d.durationMs),
      };
    case "answer":
      return { type: "answer", text: asString(d.text), limitReached: d.limitReached === true };
    case "approval_required": {
      const runId = asString(d.runId);
      if (!runId) return null;
      return {
        type: "approval_required",
        runId,
        expiresAt: asString(d.expiresAt),
        actions: (Array.isArray(d.actions) ? d.actions : []).map((raw) => {
          const a = asRecord(raw);
          return {
            actionId: asString(a.actionId),
            type: a.type === "create_document" ? "create_document" : "create_task",
            preview: asString(a.preview),
            warnings: asStrings(a.warnings),
          };
        }),
      };
    }
    case "error":
      return {
        type: "error",
        code: asString(d.code, "AGENT_FAILED"),
        message: asString(d.message, "The agent stopped because of an unexpected error. Please try again."),
      };
    case "done":
      return {
        type: "done",
        runId: typeof d.runId === "string" && d.runId ? d.runId : null,
        status: (asString(d.status, "failed") as AgentRunStatus),
      };
    default:
      return null;
  }
};

/** Incremental SSE parser for the agent stream: chunk boundaries may fall anywhere. */
export class AgentStreamParser {
  private buffer = "";

  push(chunk: string): AgentStreamEvent[] {
    this.buffer += chunk;
    const blocks = this.buffer.split(/\r?\n\r?\n/);
    this.buffer = blocks.pop() ?? "";
    const events: AgentStreamEvent[] = [];
    for (const block of blocks) {
      let name = "";
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        // Comment lines (": ping" heartbeats) carry no event.
        if (line.startsWith("event:")) name = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (!name || data.length === 0) continue;
      try {
        const event = toAgentEvent(name, JSON.parse(data.join("\n")));
        if (event) events.push(event);
      } catch {
        // A malformed payload is skipped; the run's outcome comes from `done`.
      }
    }
    return events;
  }

  /** Parse a final event that was not followed by a blank line. */
  flush(): AgentStreamEvent[] {
    if (!this.buffer.trim()) return [];
    const rest = this.buffer;
    this.buffer = "";
    return this.push(`${rest}\n\n`);
  }
}

export type AgentStreamOutcome = { kind: "done" } | { kind: "incomplete" };

/**
 * Read the agent stream to its end, handing each event to `onEvent` in order.
 * Stops at `done` (nothing after it is delivered). Returns null, without
 * delivering anything more, once `isCurrent` turns false (the user stopped the
 * run or started another).
 */
export const readAgentStream = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onEvent: (event: AgentStreamEvent) => void,
  isCurrent: () => boolean = () => true
): Promise<AgentStreamOutcome | null> => {
  const parser = new AgentStreamParser();
  const decoder = new TextDecoder();
  let finished = false;

  const deliver = (events: AgentStreamEvent[]) => {
    for (const event of events) {
      if (finished) return;
      onEvent(event);
      if (event.type === "done") finished = true;
    }
  };

  while (!finished) {
    const { done, value } = await reader.read();
    if (!isCurrent()) {
      reader.cancel().catch(() => undefined);
      return null;
    }
    if (done) break;
    if (value && value.length > 0) deliver(parser.push(decoder.decode(value, { stream: true })));
  }

  if (finished) {
    reader.cancel().catch(() => undefined);
    return { kind: "done" };
  }
  deliver(parser.push(decoder.decode()));
  deliver(parser.flush());
  return finished ? { kind: "done" } : { kind: "incomplete" };
};

// ---------------------------------------------------------------------------
// The run the page shows: a live run, or one opened from the history.
// ---------------------------------------------------------------------------

export interface AgentApproval {
  runId: string;
  expiresAt: string | null;
  actions: AgentAction[];
}

export interface AgentRunView {
  instruction: string;
  steps: AgentStep[];
  answer: string;
  limitReached: boolean;
  approval: AgentApproval | null;
  error: { code: string; message: string } | null;
  runId: string | null;
  status: AgentRunStatus | null;
  /** `done` was received (live) or the run came from the history. */
  finished: boolean;
}

export const emptyRunView = (instruction = ""): AgentRunView => ({
  instruction,
  steps: [],
  answer: "",
  limitReached: false,
  approval: null,
  error: null,
  runId: null,
  status: null,
  finished: false,
});

/** Apply one stream event. Pure: returns a new view. Events after `done` are ignored. */
export const applyAgentEvent = (view: AgentRunView, event: AgentStreamEvent): AgentRunView => {
  if (view.finished) return view;
  switch (event.type) {
    case "step": {
      const step: AgentStep = { index: event.index, tool: event.tool, input: event.input, ok: null, summary: "", durationMs: null };
      const others = view.steps.filter((s) => s.index !== event.index);
      return { ...view, steps: [...others, step].sort((a, b) => a.index - b.index) };
    }
    case "step_result": {
      const existing = view.steps.find((s) => s.index === event.index);
      const finished: AgentStep = {
        index: event.index,
        tool: existing?.tool ?? "",
        input: existing?.input ?? {},
        ok: event.ok,
        summary: event.summary,
        durationMs: event.durationMs,
      };
      const others = view.steps.filter((s) => s.index !== event.index);
      return { ...view, steps: [...others, finished].sort((a, b) => a.index - b.index) };
    }
    case "answer":
      return { ...view, answer: event.text, limitReached: event.limitReached };
    case "approval_required":
      return {
        ...view,
        approval: {
          runId: event.runId,
          expiresAt: event.expiresAt || null,
          actions: event.actions.map((a) => ({ ...a, status: "proposed", resultId: null, error: null })),
        },
      };
    case "error":
      return { ...view, error: { code: event.code, message: event.message } };
    case "done":
      return { ...view, runId: event.runId, status: event.status, finished: true };
    default:
      return view;
  }
};

/** A stored run (history) as a view. */
export const viewFromRecord = (run: AgentRunRecord): AgentRunView => ({
  instruction: run.instruction,
  steps: (run.steps ?? []).map((s) => ({ ...s, ok: s.ok, durationMs: s.durationMs })),
  answer: run.answer ?? "",
  limitReached: false,
  approval:
    run.actions && run.actions.length > 0
      ? { runId: run._id, expiresAt: run.expiresAt, actions: run.actions.map((a) => ({ ...a, warnings: a.warnings ?? [] })) }
      : null,
  error: run.status === "failed" && run.errorCode ? { code: run.errorCode, message: storedErrorMessage(run.errorCode) } : null,
  runId: run._id,
  status: run.status,
  finished: true,
});

/** Merge an approve/reject result into the view. */
export const applyDecision = (view: AgentRunView, result: AgentDecisionResult): AgentRunView => {
  if (!view.approval || view.approval.runId !== result.runId) return view;
  const byId = new Map(result.actions.map((a) => [a.actionId, a]));
  return {
    ...view,
    status: result.status,
    approval: {
      ...view.approval,
      actions: view.approval.actions.map((a) => {
        const outcome = byId.get(a.actionId);
        return outcome ? { ...a, status: outcome.status, resultId: outcome.resultId, error: outcome.error } : a;
      }),
    },
  };
};

/** Mark every still-proposed action expired (the server answered 410, or the deadline passed). */
export const expireApproval = (view: AgentRunView): AgentRunView => {
  if (!view.approval) return view;
  return {
    ...view,
    status: "expired",
    approval: {
      ...view.approval,
      actions: view.approval.actions.map((a) => (a.status === "proposed" ? { ...a, status: "expired" } : a)),
    },
  };
};

/** Milliseconds left to approve; 0 once the deadline has passed or there is none. */
export const approvalMsLeft = (approval: AgentApproval | null, now: number = Date.now()): number => {
  if (!approval?.expiresAt) return 0;
  const deadline = Date.parse(approval.expiresAt);
  return Number.isFinite(deadline) ? Math.max(0, deadline - now) : 0;
};

/** Whether the user can still approve or reject this run's proposals. */
export const canDecide = (view: AgentRunView, now: number = Date.now()): boolean =>
  view.finished &&
  view.status === "awaiting_approval" &&
  !!view.approval &&
  view.approval.actions.some((a) => a.status === "proposed") &&
  approvalMsLeft(view.approval, now) > 0;

/** "9:05" for the expiry countdown. */
export const formatCountdown = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/** The fixed error messages of a stored failed run (the stream sends them live). */
export const storedErrorMessage = (code: string): string => {
  switch (code) {
    case "LLM_UNAVAILABLE":
      return "AI service is temporarily unavailable. Please try again.";
    case "AGENT_TIMEOUT":
      return "The agent took too long and was stopped. Try a narrower instruction.";
    case "AGENT_EMPTY_ANSWER":
      return "The agent could not produce an answer. Please try again.";
    default:
      return "The agent stopped because of an unexpected error. Please try again.";
  }
};

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const AGENT_TOOL_LABELS: Record<string, string> = {
  search_knowledge_base: "Searched the knowledge base",
  list_documents: "Listed documents",
  read_document: "Read a document",
  list_tasks: "Listed tasks",
  list_boards: "Listed task boards",
  get_team_members: "Looked up team members",
  create_task: "Proposed a task",
  create_document: "Proposed a note",
};

/** Human label of a tool; unknown names are shown as they are. */
export const toolLabel = (tool: string): string => AGENT_TOOL_LABELS[tool] ?? (tool || "Tool");

/** A step's inputs as short "key: value" pairs (values are already cut by the server). */
export const describeStepInput = (input: Record<string, unknown>): string[] =>
  Object.entries(input)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([key, value]) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      const short = text.length > 80 ? `${text.slice(0, 79)}…` : text;
      return `${key.replace(/_/g, " ")}: ${short}`;
    });

export const RUN_STATUS_LABELS: Record<AgentRunStatus, string> = {
  completed: "Completed",
  failed: "Failed",
  awaiting_approval: "Awaiting approval",
  executing: "Applying changes",
  approved: "Changes applied",
  partially_failed: "Some changes failed",
  rejected: "Changes rejected",
  expired: "Approval expired",
};

export const ACTION_STATUS_LABELS: Record<AgentAction["status"], string> = {
  proposed: "Proposed",
  done: "Done",
  failed: "Failed",
  rejected: "Rejected",
  expired: "Expired",
};
