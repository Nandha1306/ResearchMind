import { Schema, model, Document } from "mongoose";

/** One tool call of an agent run, as stored (short summary only, no document text). */
export interface IAgentStep {
  index: number;
  tool: string;
  input: Record<string, unknown>;
  ok: boolean;
  summary: string;
  durationMs: number;
}

export type AgentActionStatus = "proposed" | "done" | "failed" | "rejected" | "expired";

/**
 * A change the agent proposed (Phase 5, PR 2). `args` are the resolved values
 * the approval step uses as-is (task: boardId, assigneeId, ...; note: title,
 * content, noteType; chat message: channelId, channelName, channelType, body).
 * Nothing is changed until the run's user approves.
 */
export interface IAgentAction {
  actionId: string;
  type: "create_task" | "create_document" | "post_channel_message";
  args: Record<string, unknown>;
  preview: string;
  warnings: string[];
  status: AgentActionStatus;
  /** Id of the task, note or chat message created on approval. */
  resultId: string | null;
  /** Fixed, user-facing reason when status is "failed". */
  error: string | null;
}

/**
 *   completed | failed            run ended without proposals
 *   awaiting_approval             run ended with proposals; the user decides
 *   executing                     approval accepted, actions running (single use)
 *   approved | partially_failed   after execution
 *   rejected | expired            nothing was changed
 */
export type AgentRunStatus =
  | "completed"
  | "failed"
  | "awaiting_approval"
  | "executing"
  | "approved"
  | "partially_failed"
  | "rejected"
  | "expired";

/**
 * An AI agent run (Phase 5). Private to its user, like Q&A history (SEC-023):
 * listed and approved only by { workspaceId, userId }. A separate collection
 * from AISession so the Q&A history and its queries stay unchanged. Runs the
 * client abandoned (disconnect) are never stored (ISS-015 rule).
 */
export interface IAgentRun extends Document {
  workspaceId: string;
  userId: string;
  instruction: string;
  answer: string;
  status: AgentRunStatus;
  /** Fixed error code when status is "failed" (never a provider message). */
  errorCode: string | null;
  steps: IAgentStep[];
  actions: IAgentAction[];
  /** Proposals can be approved until this time (null: nothing to approve). */
  expiresAt: Date | null;
  decidedAt: Date | null;
  rounds: number;
  aiModel: string;
  durationMs: number;
  createdAt: Date;
  updatedAt: Date;
}

const stepSchema = new Schema<IAgentStep>(
  {
    index: { type: Number, required: true },
    tool: { type: String, required: true, maxlength: 64 },
    input: { type: Schema.Types.Mixed, default: {} },
    ok: { type: Boolean, required: true },
    summary: { type: String, default: "", maxlength: 300 },
    durationMs: { type: Number, default: 0 },
  },
  { _id: false }
);

const actionSchema = new Schema<IAgentAction>(
  {
    actionId: { type: String, required: true, maxlength: 10 },
    type: { type: String, enum: ["create_task", "create_document", "post_channel_message"], required: true },
    args: { type: Schema.Types.Mixed, required: true },
    preview: { type: String, default: "", maxlength: 600 },
    warnings: { type: [String], default: [] },
    status: { type: String, enum: ["proposed", "done", "failed", "rejected", "expired"], default: "proposed" },
    resultId: { type: String, default: null },
    error: { type: String, default: null },
  },
  { _id: false }
);

const agentRunSchema = new Schema<IAgentRun>(
  {
    workspaceId: { type: String, required: true },
    userId: { type: String, required: true },
    instruction: { type: String, required: true, maxlength: 2000 },
    answer: { type: String, default: "" },
    status: {
      type: String,
      enum: ["completed", "failed", "awaiting_approval", "executing", "approved", "partially_failed", "rejected", "expired"],
      required: true,
    },
    errorCode: { type: String, default: null },
    steps: { type: [stepSchema], default: [] },
    actions: { type: [actionSchema], default: [] },
    expiresAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null },
    rounds: { type: Number, default: 0 },
    aiModel: { type: String, required: true },
    durationMs: { type: Number, default: 0 },
  },
  { timestamps: true }
);

// Per-user, newest-first history page (same shape as the AISession index).
agentRunSchema.index({ workspaceId: 1, userId: 1, createdAt: -1, _id: -1 });

export const AgentRun = model<IAgentRun>("AgentRun", agentRunSchema);
