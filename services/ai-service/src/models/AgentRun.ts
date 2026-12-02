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

export type AgentRunStatus = "completed" | "failed";

/**
 * A finished AI agent run (Phase 5). Private to its user, like Q&A history
 * (SEC-023): listed only by { workspaceId, userId }. A separate collection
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

const agentRunSchema = new Schema<IAgentRun>(
  {
    workspaceId: { type: String, required: true },
    userId: { type: String, required: true },
    instruction: { type: String, required: true, maxlength: 2000 },
    answer: { type: String, default: "" },
    status: { type: String, enum: ["completed", "failed"], required: true },
    errorCode: { type: String, default: null },
    steps: { type: [stepSchema], default: [] },
    rounds: { type: Number, default: 0 },
    aiModel: { type: String, required: true },
    durationMs: { type: Number, default: 0 },
  },
  { timestamps: true }
);

// Per-user, newest-first history page (same shape as the AISession index).
agentRunSchema.index({ workspaceId: 1, userId: 1, createdAt: -1, _id: -1 });

export const AgentRun = model<IAgentRun>("AgentRun", agentRunSchema);
