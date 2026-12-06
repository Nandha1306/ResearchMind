import crypto from "crypto";
import { grokClient, XAI_MODEL } from "../config/grok";
import { timeouts } from "../config/timeouts";
import { logLlmFailure, LLM_UNAVAILABLE_MESSAGE } from "../errors/llm.error";
import { describeErrorForLog } from "../../../../packages/shared/errors/safe-error";
import { agentLimits } from "./agent.config";
import { buildAgentSystemPrompt, wrapToolResult } from "./agent.prompt";
import { getAsUser } from "./service-clients";
import { dropNullArguments, findTool, toolDefinitions } from "./tools/registry";
import { AgentToolError, type ActionType, type AgentContext } from "./tools/types";
import type { IAgentStep } from "../models/AgentRun";

/**
 * The AI agent loop (Phase 5). Read tools run during the loop; write tools
 * only propose changes, which run after the user approves them
 * (agent-approval.service.ts).
 *
 *   ask the LLM (with the tool list) -> run the tools it requests -> give it
 *   the results -> repeat, until it answers without a tool call.
 *
 * Bounded by AGENT_MAX_ROUNDS, AGENT_MAX_TOOL_CALLS, AGENT_RUN_TIMEOUT_MS
 * and AGENT_MAX_CONTEXT_CHARS. When a round or tool-call limit is reached the
 * LLM is asked once more, without tools, to answer from what it has.
 *
 * Security:
 *  - tools act with the caller's own token (services apply their usual rules);
 *  - only registered tools run; arguments are validated by each tool's zod schema;
 *  - tool results are wrapped as untrusted data (SEC-011);
 *  - errors reach the client as fixed codes/messages; details are logged redacted.
 */

export type AgentEventType = "step" | "step_result" | "answer" | "approval_required" | "error" | "done";

export type AgentErrorCode =
  | "LLM_UNAVAILABLE"
  | "LLM_RATE_LIMITED"
  | "AGENT_TIMEOUT"
  | "AGENT_EMPTY_ANSWER"
  | "AGENT_FAILED";

export const AGENT_ERROR_MESSAGES: Record<AgentErrorCode, string> = {
  LLM_UNAVAILABLE: LLM_UNAVAILABLE_MESSAGE,
  LLM_RATE_LIMITED: "The AI usage limit has been reached. Please try again in a few minutes.",
  AGENT_TIMEOUT: "The agent took too long and was stopped. Try a narrower instruction.",
  AGENT_EMPTY_ANSWER: "The agent could not produce an answer. Please try again.",
  AGENT_FAILED: "The agent stopped because of an unexpected error. Please try again.",
};

export interface AgentRunInput {
  workspaceId: string;
  userId: string;
  authHeader: string;
  instruction: string;
  emit: (event: AgentEventType, data: unknown) => void;
  /** Aborted when the client disconnects. */
  signal: AbortSignal;
}

/** A change a write tool proposed during the run (performed only after approval). */
export interface ProposedAction {
  actionId: string;
  type: ActionType;
  args: Record<string, unknown>;
  preview: string;
  warnings: string[];
}

export interface AgentRunResult {
  status: "completed" | "failed" | "aborted";
  answer: string;
  errorCode: AgentErrorCode | null;
  steps: IAgentStep[];
  rounds: number;
  limitReached: boolean;
  aiModel: string;
  /** Proposed changes (completed runs only; a failed run proposes nothing). */
  proposals: ProposedAction[];
}

/**
 * Provider retries for one agent LLM call. Each round resends the whole
 * conversation, so on a small tokens-per-minute quota (Groq's free tier:
 * 8,000) a run regularly meets 429; the SDK waits as the provider's
 * retry-after says. Bounded by the run timeout (AGENT_RUN_TIMEOUT_MS).
 */
export const AGENT_LLM_MAX_RETRIES = 5;

/** The LLM client (a property so tests can replace it with a scripted fake). */
export const agentLlm = {
  complete: (params: any, options: { timeout: number; signal: AbortSignal }) =>
    grokClient.chat.completions.create(params, { ...options, maxRetries: AGENT_LLM_MAX_RETRIES }) as Promise<any>,
};

type Message = Record<string, any>;

const FINAL_ANSWER_REQUEST =
  "The tool or round limit for this run has been reached. Do not call any more tools. Answer now, as well as you can, from the information gathered so far, and say what you could not check.";

/** Short, safe copy of tool arguments for the client and the stored run. */
export const sanitiseInput = (args: unknown): Record<string, unknown> => {
  if (!args || typeof args !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args as Record<string, unknown>).slice(0, 10)) {
    if (typeof value === "string") out[key] = value.length > 200 ? `${value.slice(0, 200)}…` : value;
    else if (typeof value === "number" || typeof value === "boolean" || value === null) out[key] = value;
  }
  return out;
};

const contentLength = (messages: Message[]) =>
  messages.reduce((sum, m) => sum + (typeof m.content === "string" ? m.content.length : 0) + JSON.stringify(m.tool_calls ?? "").length, 0);

/**
 * Keep the conversation under the context budget: the oldest tool results are
 * replaced by a placeholder first (the system prompt, the instruction and the
 * newest results are kept). Pure; exported for tests.
 */
export const fitContext = (messages: Message[], maxChars: number): Message[] => {
  const out = messages.map((m) => ({ ...m }));
  for (let i = 0; i < out.length && contentLength(out) > maxChars; i++) {
    const m = out[i];
    if (m.role === "tool" && typeof m.content === "string" && !m.content.startsWith("[omitted")) {
      // Never drop the most recent tool result of the conversation.
      const isNewest = !out.slice(i + 1).some((later) => later.role === "tool");
      if (!isNewest) m.content = "[omitted to stay within the context limit; call the tool again if needed]";
    }
  }
  return out;
};

const llmErrorReason = (error: unknown) => {
  const e = error as { name?: string; status?: number; message?: string } | null;
  return e?.name === "AbortError" ||
    e?.name === "APIConnectionTimeoutError" ||
    e?.status === 408 ||
    e?.status === 504 ||
    /timeout|timed out/i.test(String(e?.message ?? ""))
    ? ("timeout" as const)
    : ("request_failed" as const);
};

/**
 * The provider refused the model's own tool call (Groq validates arguments
 * against the schema: 400 `tool_use_failed`). Not an outage: the same round
 * is asked again once, a little less deterministically.
 */
const isRejectedToolCall = (error: unknown) => {
  const e = error as { status?: number; code?: string; error?: { code?: string } } | null;
  return e?.status === 400 && (e?.code === "tool_use_failed" || e?.error?.code === "tool_use_failed");
};

/**
 * The request was larger than the provider accepts at once (Groq's free tier:
 * 413 "Request too large ... tokens per minute"). The round is retried with a
 * smaller context: the oldest tool results are dropped first (fitContext).
 */
const isRequestTooLarge = (error: unknown) => {
  const e = error as { status?: number } | null;
  return e?.status === 413;
};

/**
 * The provider's usage limit is used up (429; Groq's free tier: tokens per
 * minute or per day). The SDK has already retried with back-off, so the run
 * fails, but with a message that says to wait instead of "unavailable".
 */
const isRateLimited = (error: unknown) => (error as { status?: number } | null)?.status === 429;

/**
 * Seconds until the provider accepts requests again, or null when unknown:
 * the `retry-after` header, else "try again in 5m12.3s" in the provider's
 * message (read server-side only; the text itself never reaches the client).
 * Pure; exported for tests.
 */
export const rateLimitWaitSeconds = (error: unknown): number | null => {
  const e = error as { headers?: { get?: (name: string) => string | null } | Record<string, string>; message?: string } | null;
  const headers = e?.headers;
  const header =
    typeof (headers as any)?.get === "function"
      ? (headers as any).get("retry-after")
      : (headers as Record<string, string> | undefined)?.["retry-after"];
  const fromHeader = Number(header);
  if (header && Number.isFinite(fromHeader) && fromHeader > 0) return Math.ceil(fromHeader);

  const match = /try again in\s+((?:\d+(?:\.\d+)?(?:ms|h|m|s)){1,4})/i.exec(String(e?.message ?? ""));
  if (!match) return null;
  const unit: Record<string, number> = { h: 3600, m: 60, s: 1, ms: 0.001 };
  let seconds = 0;
  for (const [, value, u] of match[1].matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/gi)) seconds += Number(value) * unit[u.toLowerCase()];
  return seconds > 0 ? Math.ceil(seconds) : null;
};

/** "Please try again in about 6 minutes." when the wait is known. Pure; exported for tests. */
export const rateLimitMessage = (waitSeconds: number | null): string => {
  if (waitSeconds === null) return AGENT_ERROR_MESSAGES.LLM_RATE_LIMITED;
  const minutes = Math.ceil(waitSeconds / 60);
  const wait =
    waitSeconds < 60 ? "about a minute" : minutes < 120 ? `about ${minutes} minutes` : `about ${Math.ceil(minutes / 60)} hours`;
  return `The AI usage limit has been reached. Please try again in ${wait}.`;
};
/**
 * Remove citations of the internal tool-result blocks from the answer: models
 * sometimes cite them like sources (`【tool-result-<nonce>】`,
 * `<tool-result-<nonce> ...>`). They mean nothing to the user. Hyphens may
 * come back as other dash characters. Pure; exported for tests.
 */
export const stripToolResultMarkers = (text: string, nonce: string): string => {
  const dash = String.raw`[-‐-―−]`;
  const marker = String.raw`tool${dash}result${dash}${nonce}`;
  return text
    .replace(new RegExp(String.raw`\s?【[^】]*${marker}[^】]*】`, "g"), "")
    .replace(new RegExp(String.raw`</?${marker}[^>]*>`, "g"), "")
    .replace(new RegExp(String.raw`\s?\[?${marker}\]?`, "g"), "");
};

/** Lower-case words of a search query, for spotting repeats. */
const queryWords = (query: string) => new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/**
 * True when `query` is nearly the same as one already searched in this run:
 * all its words were already in an earlier query (a narrower rewording), or
 * the two share most of their words (Jaccard >= 0.75). Models tend to re-run
 * the same search when something is not in the workspace, which costs
 * rounds, tokens and time. A query that adds a new aspect still runs.
 * Pure; exported for tests.
 */
export const isRepeatedSearch = (query: string, previous: readonly string[]): boolean => {
  const words = queryWords(query);
  if (words.size === 0) return false;
  return previous.some((earlier) => {
    const other = queryWords(earlier);
    let shared = 0;
    for (const word of words) if (other.has(word)) shared++;
    if (shared === words.size) return true;
    const union = words.size + other.size - shared;
    return union > 0 && shared / union >= 0.75;
  });
};

export const REPEATED_SEARCH_MESSAGE =
  "Not searched again: an almost identical search already ran in this run, and its results above are all the workspace has on this. If it was not found, it is not in this workspace: say so in the answer.";

/** Smallest context budget a shrinking retry goes down to (chars). */
const MIN_CONTEXT_CHARS = 8_000;

const fetchWorkspaceName = async (ctx: AgentContext): Promise<string | null> => {
  try {
    const body = await getAsUser("workspace", `/api/workspaces/${encodeURIComponent(ctx.workspaceId)}`, ctx);
    const name = body?.data?.name;
    return typeof name === "string" && name.trim() ? name.trim() : null;
  } catch {
    return null; // the name is context only; the run continues without it
  }
};

export const runAgent = async (input: AgentRunInput): Promise<AgentRunResult> => {
  const timeoutSignal = AbortSignal.timeout(agentLimits.runTimeoutMs());
  const signal = AbortSignal.any([input.signal, timeoutSignal]);
  const ctx: AgentContext = {
    workspaceId: input.workspaceId,
    userId: input.userId,
    authHeader: input.authHeader,
    signal,
  };
  const nonce = crypto.randomBytes(8).toString("hex");
  const steps: IAgentStep[] = [];
  let rounds = 0;
  let toolCalls = 0;
  let limitReached = false;
  const proposals: ProposedAction[] = [];
  const maxProposals = agentLimits.maxProposedActions();

  const result = (status: AgentRunResult["status"], answer: string, errorCode: AgentErrorCode | null): AgentRunResult => ({
    status,
    answer,
    errorCode,
    steps,
    rounds,
    limitReached,
    aiModel: XAI_MODEL,
    // Only a completed run offers its proposals for approval.
    proposals: status === "completed" ? proposals : [],
  });

  const fail = (code: AgentErrorCode, message = AGENT_ERROR_MESSAGES[code]): AgentRunResult => {
    if (input.signal.aborted) return result("aborted", "", null);
    input.emit("error", { code, message });
    return result("failed", "", code);
  };

  const workspaceName = await fetchWorkspaceName(ctx);
  const messages: Message[] = [
    {
      role: "system",
      content: buildAgentSystemPrompt({ workspaceName, today: new Date().toISOString().slice(0, 10), nonce }),
    },
    { role: "user", content: input.instruction },
  ];

  const maxRounds = agentLimits.maxRounds();
  const maxToolCalls = agentLimits.maxToolCalls();
  let retryingRejectedToolCall = false;
  let contextBudget = agentLimits.maxContextChars();
  const searchedQueries: string[] = [];

  while (true) {
    if (input.signal.aborted) return result("aborted", "", null);
    if (timeoutSignal.aborted) return fail("AGENT_TIMEOUT");

    // After the last allowed round (or a tool-call limit), one final call without tools.
    const finalCall = limitReached || rounds >= maxRounds;
    if (finalCall && !limitReached) limitReached = true;
    rounds++;

    let response: any;
    try {
      response = await agentLlm.complete(
        {
          model: XAI_MODEL,
          messages: fitContext(
            finalCall ? [...messages, { role: "user", content: FINAL_ANSWER_REQUEST }] : messages,
            contextBudget
          ),
          ...(finalCall ? {} : { tools: toolDefinitions(), tool_choice: "auto" }),
          temperature: retryingRejectedToolCall ? 0.5 : 0.1,
          max_tokens: agentLimits.maxOutputTokens(),
        },
        { timeout: timeouts.llmRequestMs(), signal }
      );
    } catch (error) {
      if (input.signal.aborted) return result("aborted", "", null);
      if (timeoutSignal.aborted) return fail("AGENT_TIMEOUT");
      logLlmFailure("agent", llmErrorReason(error), error);
      if (isRequestTooLarge(error) && contextBudget > MIN_CONTEXT_CHARS) {
        contextBudget = Math.max(MIN_CONTEXT_CHARS, Math.floor(Math.min(contextBudget, contentLength(messages)) / 2));
        rounds--;
        continue;
      }
      if (isRejectedToolCall(error) && !retryingRejectedToolCall) {
        retryingRejectedToolCall = true;
        rounds--;
        continue;
      }
      if (isRateLimited(error)) return fail("LLM_RATE_LIMITED", rateLimitMessage(rateLimitWaitSeconds(error)));
      return fail("LLM_UNAVAILABLE");
    }
    retryingRejectedToolCall = false;

    const message = response?.choices?.[0]?.message;
    if (!message) {
      logLlmFailure("agent", "malformed_content");
      return fail("LLM_UNAVAILABLE");
    }

    const calls: any[] = finalCall
      ? []
      : (Array.isArray(message.tool_calls) ? message.tool_calls : []).filter((c: any) => c?.type === "function" && c.function);

    if (calls.length === 0) {
      const answer = typeof message.content === "string" ? stripToolResultMarkers(message.content, nonce).trim() : "";
      if (!answer) {
        logLlmFailure("agent", "empty_content");
        return fail("AGENT_EMPTY_ANSWER");
      }
      input.emit("answer", { text: answer, limitReached });
      return result("completed", answer, null);
    }

    // The assistant turn, rebuilt with only the fields the API needs
    // (content null when the model sent none, as the OpenAI format expects).
    messages.push({
      role: "assistant",
      content: typeof message.content === "string" && message.content !== "" ? message.content : null,
      tool_calls: calls.map((c) => ({
        id: String(c.id),
        type: "function",
        function: { name: String(c.function.name), arguments: String(c.function.arguments ?? "{}") },
      })),
    });

    for (const call of calls) {
      if (input.signal.aborted) return result("aborted", "", null);
      if (timeoutSignal.aborted) return fail("AGENT_TIMEOUT");

      const name = String(call.function.name);
      const reply = (content: string) => messages.push({ role: "tool", tool_call_id: String(call.id), content });

      if (toolCalls >= maxToolCalls) {
        limitReached = true;
        reply(wrapToolResult(name, { error: "Tool call limit reached for this run; not executed." }, nonce, 500));
        continue;
      }
      toolCalls++;

      const index = steps.length + 1;
      const tool = findTool(name);
      let parsedArgs: unknown = {};
      let argError: string | null = null;
      if (!tool) {
        argError = `Unknown tool "${name.slice(0, 64)}". Available tools are listed in the tool definitions.`;
      } else {
        try {
          parsedArgs = dropNullArguments(JSON.parse(String(call.function.arguments || "{}")));
        } catch {
          argError = "The tool arguments were not valid JSON.";
        }
        if (!argError) {
          const check = tool.schema.safeParse(parsedArgs);
          if (check.success) parsedArgs = check.data;
          else
            argError = `Invalid arguments: ${check.error.issues
              .slice(0, 5)
              .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
              .join("; ")}`;
        }
      }

      const input_ = sanitiseInput(parsedArgs);
      input.emit("step", { index, tool: tool ? tool.name : name.slice(0, 64), input: input_ });
      const started = Date.now();

      let ok = false;
      let summary: string;
      let payload: unknown;
      const searchQuery =
        tool?.name === "search_knowledge_base" && !argError ? String((parsedArgs as { query?: unknown }).query ?? "") : null;
      if (argError || !tool) {
        summary = argError ?? "Unknown tool";
        payload = { error: summary };
      } else if (searchQuery !== null && isRepeatedSearch(searchQuery, searchedQueries)) {
        summary = "Repeated search; not run again";
        payload = { error: REPEATED_SEARCH_MESSAGE };
      } else {
        if (searchQuery !== null) searchedQueries.push(searchQuery);
        try {
          if (tool.kind === "read") {
            const output = await tool.execute(parsedArgs, ctx);
            ok = true;
            summary = tool.summarize(output);
            payload = output;
          } else if (proposals.length >= maxProposals) {
            summary = `Proposal limit reached (${maxProposals} changes per run); not proposed.`;
            payload = { error: summary };
          } else {
            // Write tools never change anything here: they PROPOSE a change,
            // which runs only after the user approves it.
            const proposal = await tool.propose(parsedArgs, ctx);
            const actionId = `a${proposals.length + 1}`;
            proposals.push({ actionId, type: tool.actionType, ...proposal });
            ok = true;
            summary = `Proposed: ${proposal.preview}`;
            payload = {
              status: "proposed",
              actionId,
              preview: proposal.preview,
              warnings: proposal.warnings,
              note: "Not done yet: the user will review and approve or reject this change after your answer.",
            };
          }
        } catch (error) {
          if (input.signal.aborted) return result("aborted", "", null);
          if (timeoutSignal.aborted) return fail("AGENT_TIMEOUT");
          if (error instanceof AgentToolError) {
            summary = error.message;
          } else {
            console.error(`[ai-service] Agent tool ${tool.name} failed:`, describeErrorForLog(error));
            summary = "The tool failed unexpectedly.";
          }
          payload = { error: summary };
        }
      }

      const durationMs = Date.now() - started;
      const step: IAgentStep = { index, tool: tool ? tool.name : name.slice(0, 64), input: input_, ok, summary: summary.slice(0, 300), durationMs };
      steps.push(step);
      input.emit("step_result", { index, ok, summary: step.summary, durationMs });
      reply(wrapToolResult(step.tool, payload, nonce, agentLimits.toolResultMaxChars()));
    }
  }
};
