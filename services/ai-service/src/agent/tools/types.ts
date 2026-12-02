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

export interface AgentTool<Args = any, Result = unknown> {
  name: string;
  /** What the LLM reads to decide when to use the tool. */
  description: string;
  /** Validates the LLM's arguments; also converted to the JSON schema the LLM sees. */
  schema: z.ZodType<Args>;
  /** "read" tools run during the loop. "write" tools arrive in PR 2 (approval). */
  kind: "read" | "write";
  execute(args: Args, ctx: AgentContext): Promise<Result>;
  /** One short line for the step feed (no document text). */
  summarize(result: Result): string;
}
