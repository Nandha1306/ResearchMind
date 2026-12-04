import type { z } from "zod";
import { grokClient, XAI_MODEL } from "../config/grok";
import { timeouts } from "../config/timeouts";
import { LlmUnavailableError, isLlmUnavailableError, logLlmFailure } from "../errors/llm.error";
import { reviewLimits } from "./review.config";

/**
 * LLM calls of the literature review (Phase 6).
 *
 * Retries: the OpenAI SDK retries 429 / 408 / 409 / 5xx itself and waits as
 * the provider's `retry-after` header says; each call here sets the number of
 * retries (REVIEW_LLM_MAX_RETRIES). The review's calls run one after another,
 * so a review never bursts past the provider's per-minute token limit.
 *
 * Failures become LlmUnavailableError (fixed client message); an aborted
 * call (client gone, run timeout) rethrows the abort as ReviewAbortedError.
 */

/** The LLM client (a property so tests can replace it with a scripted fake). */
export const reviewLlm = {
  complete: (params: any, options: { timeout: number; signal: AbortSignal; maxRetries: number }) =>
    grokClient.chat.completions.create(params, options) as Promise<any>,
};

/** The run was stopped (client disconnected or the run timed out). */
export class ReviewAbortedError extends Error {
  constructor() {
    super("The review was stopped");
    this.name = "ReviewAbortedError";
  }
}

const isTimeout = (error: unknown) => {
  const e = error as { name?: string; status?: number; message?: string } | null;
  return (
    e?.name === "APIConnectionTimeoutError" ||
    e?.status === 408 ||
    e?.status === 504 ||
    /timeout|timed out/i.test(String(e?.message ?? ""))
  );
};

const requestOptions = (signal: AbortSignal) => ({
  timeout: timeouts.llmRequestMs(),
  signal,
  maxRetries: reviewLimits.llmMaxRetries(),
});

/** Remove accidental Markdown fences around JSON. Pure; exported for tests. */
export const stripJsonFences = (content: string) =>
  content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

/**
 * One JSON call, checked against `schema`. Asks for the provider's JSON mode;
 * if the provider rejects it (400), retries once without it (as the meeting
 * summarizer does, ISS-030). A reply cut off at the token limit, unparsable
 * JSON or a schema mismatch is a failure ("malformed_content"), never a
 * half-accepted result.
 */
export const completeJson = async <S extends z.ZodTypeAny>(
  schema: S,
  { system, user, maxTokens, signal, operation }: { system: string; user: string; maxTokens: number; signal: AbortSignal; operation: string }
): Promise<z.infer<S>> => {
  const params = {
    model: XAI_MODEL,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    temperature: 0.2,
    max_tokens: maxTokens,
  };

  let response: any;
  try {
    try {
      response = await reviewLlm.complete({ ...params, response_format: { type: "json_object" } }, requestOptions(signal));
    } catch (error) {
      if ((error as { status?: number })?.status !== 400 || signal.aborted) throw error;
      response = await reviewLlm.complete(params, requestOptions(signal));
    }
  } catch (error) {
    if (signal.aborted) throw new ReviewAbortedError();
    const reason = isTimeout(error) ? "timeout" : "request_failed";
    logLlmFailure(operation, reason, error);
    throw new LlmUnavailableError(reason, { cause: error });
  }
  if (signal.aborted) throw new ReviewAbortedError();

  const choice = response?.choices?.[0];
  if (choice?.finish_reason === "length") {
    logLlmFailure(operation, "malformed_content");
    throw new LlmUnavailableError("malformed_content");
  }
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    logLlmFailure(operation, "empty_content");
    throw new LlmUnavailableError("empty_content");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFences(content));
  } catch {
    logLlmFailure(operation, "malformed_content");
    throw new LlmUnavailableError("malformed_content");
  }
  const checked = schema.safeParse(parsed);
  if (!checked.success) {
    // The issue paths only (never the values: they can echo paper text).
    console.error(
      `[ai-service] ${operation}: model output did not match the schema at ${checked.error.issues
        .slice(0, 5)
        .map((issue) => issue.path.join(".") || "(root)")
        .join(", ")}`
    );
    logLlmFailure(operation, "malformed_content");
    throw new LlmUnavailableError("malformed_content");
  }
  return checked.data;
};

/**
 * One streamed Markdown call. `onToken` receives each piece as it arrives.
 * An idle watchdog (LLM_STREAM_IDLE_TIMEOUT_MS) aborts a stream that stalls.
 * Returns the whole text; empty text is a failure.
 */
export const streamMarkdown = async ({
  system,
  user,
  maxTokens,
  signal,
  operation,
  onToken,
}: {
  system: string;
  user: string;
  maxTokens: number;
  signal: AbortSignal;
  operation: string;
  onToken: (text: string) => void;
}): Promise<string> => {
  const idle = new AbortController();
  let idleTimer: NodeJS.Timeout | undefined;
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idle.abort(), timeouts.llmStreamIdleMs());
  };
  const combined = AbortSignal.any([signal, idle.signal]);
  let text = "";

  try {
    armIdle();
    const stream = await reviewLlm.complete(
      {
        model: XAI_MODEL,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: 0.2,
        max_tokens: maxTokens,
        stream: true,
      },
      requestOptions(combined)
    );
    for await (const chunk of stream) {
      if (signal.aborted) break;
      const delta = chunk?.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta) {
        armIdle();
        text += delta;
        onToken(delta);
      }
    }
  } catch (error) {
    if (signal.aborted) throw new ReviewAbortedError();
    if (isLlmUnavailableError(error)) throw error;
    const reason = idle.signal.aborted || isTimeout(error) ? "timeout" : text ? "stream_interrupted" : "request_failed";
    logLlmFailure(operation, reason, error);
    throw new LlmUnavailableError(reason, { cause: error, partialAnswer: text });
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
  }

  if (signal.aborted) throw new ReviewAbortedError();
  if (!text.trim()) {
    logLlmFailure(operation, "empty_content");
    throw new LlmUnavailableError("empty_content");
  }
  return text.trim();
};
