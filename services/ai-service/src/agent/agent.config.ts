import { readBoundedIntEnv } from "../../../../packages/shared/config/bounded-env";

/**
 * Limits of one AI agent run (Phase 5). Read on each use so tests can change
 * them without reloading modules; invalid values fall back to the defaults
 * with a one-time warning (packages/shared/config/bounded-env.ts).
 *
 *   AGENT_MAX_ROUNDS             8       LLM calls per run
 *   AGENT_MAX_TOOL_CALLS         15      tool executions per run
 *   AGENT_RUN_TIMEOUT_MS         120000  whole run (LLM calls + tools)
 *   AGENT_TOOL_TIMEOUT_MS        20000   one tool execution
 *   AGENT_TOOL_RESULT_MAX_CHARS  8000    tool result text given to the LLM
 *   AGENT_MAX_CONTEXT_CHARS      60000   all text sent to the LLM in one call
 *   AGENT_READ_DOCUMENT_CHARS    12000   characters read_document returns
 *   AGENT_MAX_OUTPUT_TOKENS      4096    tokens the LLM may write per call
 *   AGENT_MAX_PROPOSED_ACTIONS   20      changes one run may propose
 *   AGENT_APPROVAL_TTL_MS        600000  how long a proposal can be approved
 */
export const agentLimits = {
  maxRounds: () => readBoundedIntEnv("AGENT_MAX_ROUNDS", 8, 1, 20),
  maxToolCalls: () => readBoundedIntEnv("AGENT_MAX_TOOL_CALLS", 15, 1, 50),
  runTimeoutMs: () => readBoundedIntEnv("AGENT_RUN_TIMEOUT_MS", 120_000, 5_000, 600_000),
  toolTimeoutMs: () => readBoundedIntEnv("AGENT_TOOL_TIMEOUT_MS", 20_000, 1_000, 120_000),
  toolResultMaxChars: () => readBoundedIntEnv("AGENT_TOOL_RESULT_MAX_CHARS", 8_000, 500, 50_000),
  maxContextChars: () => readBoundedIntEnv("AGENT_MAX_CONTEXT_CHARS", 60_000, 5_000, 400_000),
  readDocumentChars: () => readBoundedIntEnv("AGENT_READ_DOCUMENT_CHARS", 12_000, 500, 50_000),
  /** Tokens the LLM may write per call (room for a proposed note's content). */
  maxOutputTokens: () => readBoundedIntEnv("AGENT_MAX_OUTPUT_TOKENS", 4_096, 512, 16_384),
  /** Changes one run may propose (create_task / create_document / post_channel_message). */
  maxProposedActions: () => readBoundedIntEnv("AGENT_MAX_PROPOSED_ACTIONS", 20, 1, 50),
  /** How long proposed changes can be approved. */
  approvalTtlMs: () => readBoundedIntEnv("AGENT_APPROVAL_TTL_MS", 600_000, 60_000, 3_600_000),
};

/** Most items a list tool returns to the LLM (documents, tasks, members). */
export const AGENT_LIST_LIMIT = 50;
