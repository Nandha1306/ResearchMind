import type { z } from "zod";

/** What every tool execution knows about the run. */
export interface AgentContext {
  workspaceId: string;
  userId: string;
  /** The caller's own `Authorization` header: services apply their usual checks. */
  authHeader: string;
  /** Aborted when the client disconnects or the run times out. */
  signal: AbortSignal;
}

/**
 * A failure the LLM may see (the message is fixed, safe text: never a
 * provider payload, URL or stack). The agent returns it to the LLM as the
 * tool result so it can try something else or explain.
 */
export class AgentToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentToolError";
  }
}

interface ToolBase<Args> {
  name: string;
  /** What the LLM reads to decide when to use the tool. */
  description: string;
  /** Validates the LLM's arguments; also converted to the JSON schema the LLM sees. */
  schema: z.ZodType<Args>;
}

/** Runs during the loop and returns data to the LLM. */
export interface AgentReadTool<Args = any, Result = unknown> extends ToolBase<Args> {
  kind: "read";
  execute(args: Args, ctx: AgentContext): Promise<Result>;
  /** One short line for the step feed (no document text). */
  summarize(result: Result): string;
}

export type ActionType = "create_task" | "create_document" | "post_channel_message";

/** A change the agent wants to make; nothing happens until the user approves it. */
export interface Proposal {
  /** Normalised, fully resolved arguments the approval step will use as-is. */
  args: Record<string, unknown>;
  /** One line shown to the user (and to the LLM). */
  preview: string;
  /** Things the user should know (e.g. an assignee name that matched nobody). */
  warnings: string[];
}

/**
 * Never changes anything during the loop: `propose` validates and resolves
 * the arguments (it may read, e.g. boards and members) and returns a
 * proposal. The approval route performs it later, with the user's token.
 */
export interface AgentWriteTool<Args = any> extends ToolBase<Args> {
  kind: "write";
  actionType: ActionType;
  propose(args: Args, ctx: AgentContext): Promise<Proposal>;
}

export type AgentTool = AgentReadTool | AgentWriteTool;
