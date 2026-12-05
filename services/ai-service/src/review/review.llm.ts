import type { z } from "zod";
import { grokClient, XAI_MODEL } from "../config/grok";
import { timeouts } from "../config/timeouts";
import { LlmUnavailableError, isLlmUnavailableError, logLlmFailure } from "../errors/llm.error";
import { reviewLimits } from "./review.config";
import { backupLlm } from "../config/backup-llm";

/**
 * LLM calls of the literature review (Phase 6).
 *
 * Retries are done here, not by the OpenAI SDK (its maxRetries is 0), so a
 * wait can be reported to the user and Groq's 413 "tokens per minute" answer
 * is handled (the SDK never retries a 413):
 *   - provider rate limit (429, or 413 rate_limit_exceeded): wait as the
 *     retry-after header (or the message) says, up to REVIEW_RATE_LIMIT_WAITS
 *     times; `onWait` is told. When the provider asks for a LONGER wait than
 *     REVIEW_RATE_LIMIT_MAX_WAIT_MS (a used-up daily quota: Groq's "tokens per
 *     day" asks for minutes), there is no wait: ProviderQuotaError stops the
 *     review, since every later call would be refused too. A request that can
 *     never fit the per-minute limit ("Requested" above "Limit") fails at once;
 *   - 408 / 409 / 5xx / a lost connection or a request timeout: short
 *     exponential backoff, up to REVIEW_LLM_MAX_RETRIES times;
 *   - anything else (400, 401, a real 413 ...) fails at once.
 * Every wait ends at once when the review is stopped.
 *
 * Backup provider (config/backup-llm.ts, e.g. Google Gemini): only when the
 * review's user allowed it (ProviderRoute.backup). Then the primary never
 * waits on a rate limit: the call goes to the backup at once, and the primary
 * rests for as long as it asked (60 s after a failure) before it is tried
 * again. Any primary failure (rate limit, used-up quota, error after its
 * retries, unusable output) moves the call to the backup, unless a section
 * already streamed text. The backup's own rate limits are waited on as above.
 *
 * Failures become LlmUnavailableError (fixed client message), a used-up
 * quota stays ProviderQuotaError; an aborted call (client gone, run timeout)
 * rethrows the abort as ReviewAbortedError.
 */

/** The LLM client (a property so tests can replace it with a scripted fake). */
export const reviewLlm = {
  complete: (params: any, options: { timeout: number; signal: AbortSignal; maxRetries: number }) =>
    grokClient.chat.completions.create(params, options) as Promise<any>,
  /** The backup provider (only called when a route has one). */
  completeBackup: (params: any, options: { timeout: number; signal: AbortSignal; maxRetries: number }) => {
    const backup = backupLlm();
    if (!backup) throw new Error("The backup AI provider is not configured");
    return backup.client.chat.completions.create(params, options) as Promise<any>;
  },
  /** Wait `ms`, or less when `signal` aborts (replaceable in tests). */
  sleep: (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
    }),
};

/** The run was stopped (client disconnected or the run timed out). */
export class ReviewAbortedError extends Error {
  constructor() {
    super("The review was stopped");
    this.name = "ReviewAbortedError";
  }
}

/**
 * The provider's usage limit is used up for longer than the review may wait
 * (REVIEW_RATE_LIMIT_MAX_WAIT_MS). Not retried and not turned into a
 * fallback read: the review stops (LLM_QUOTA_EXCEEDED).
 */
export class ProviderQuotaError extends Error {
  /** How long the provider asked to wait, in ms (null: it did not say). */
  readonly retryAfterMs: number | null;
  constructor(retryAfterMs: number | null) {
    super("The AI provider's usage limit has been reached");
    this.name = "ProviderQuotaError";
    this.retryAfterMs = retryAfterMs;
  }
}

/** The primary is rate limited while a backup is available: the call moves to the backup (no wait). */
export class ProviderBusyError extends ProviderQuotaError {
  constructor(retryAfterMs: number | null) {
    super(retryAfterMs);
    this.name = "ProviderBusyError";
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
  // Retries are done by callWithRetries (see the top of this file).
  maxRetries: 0,
});

type ProviderError = {
  status?: number;
  name?: string;
  message?: string;
  code?: string | null;
  type?: string;
  error?: { code?: string; type?: string; message?: string } | null;
  headers?: { get?: (name: string) => string | null } | Record<string, string> | null;
};

const headerOf = (error: ProviderError, name: string): string | null => {
  const headers = error?.headers;
  if (!headers) return null;
  if (typeof (headers as { get?: unknown }).get === "function") return (headers as { get: (n: string) => string | null }).get(name);
  const value = (headers as Record<string, string>)[name];
  return typeof value === "string" ? value : null;
};

/** The provider's per-minute (or per-day) rate limit: 429, or Groq's 413 "tokens per minute". */
export const isRateLimited = (error: unknown): boolean => {
  const e = error as ProviderError | null;
  if (!e) return false;
  if (e.status === 429) return true;
  if (e.status !== 413) return false;
  const code = e.code ?? e.error?.code ?? "";
  const text = `${e.message ?? ""} ${e.error?.message ?? ""}`;
  return code === "rate_limit_exceeded" || /tokens per minute|rate limit/i.test(text);
};

/**
 * A per-minute limit that this request alone exceeds ("Limit 8000, Requested
 * 8929" on Groq's tokens-per-minute answer): waiting never helps. Pure.
 */
export const exceedsPerMinuteLimit = (error: unknown): boolean => {
  const e = error as ProviderError | null;
  const text = `${e?.message ?? ""} ${e?.error?.message ?? ""}`;
  const match = /per minute[^:]*:\s*Limit (\d+),(?: Used \d+,)? Requested (\d+)/i.exec(text);
  return Boolean(match && Number(match[2]) > Number(match[1]));
};

/** Worth another try after a short pause: 408, 409, 5xx, a lost connection or a request timeout. */
const isTransient = (error: unknown): boolean => {
  const e = error as ProviderError | null;
  if (!e) return false;
  if (typeof e.status === "number") return e.status === 408 || e.status === 409 || e.status >= 500;
  return e.name === "APIConnectionError" || e.name === "APIConnectionTimeoutError";
};

/**
 * How long the provider asks us to wait, in ms: retry-after-ms, retry-after
 * (seconds or an HTTP date), or "try again in 7.5s" / "in 120ms" /
 * "in 9m34.56s" / "in 1h2m3s" in the message. Null when it does not say.
 * Pure; exported for tests.
 */
export const retryAfterMs = (error: unknown, now: number = Date.now()): number | null => {
  const e = error as ProviderError;
  const ms = Number(headerOf(e, "retry-after-ms"));
  if (Number.isFinite(ms) && ms > 0) return ms;
  const after = headerOf(e, "retry-after");
  if (after) {
    const seconds = Number(after);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const date = Date.parse(after);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  const text = `${e?.message ?? ""} ${e?.error?.message ?? ""}`;
  const match = /try again in ((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)/i.exec(text);
  if (!match) return null;
  const UNIT_MS: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1_000, ms: 1 };
  let total = 0;
  for (const [, value, unit] of match[1].matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/gi)) total += Number(value) * UNIT_MS[unit.toLowerCase()];
  return Math.round(total);
};

/** Extra request parameters for the configured model (gpt-oss: think briefly, it counts as output). */
export const providerExtras = (model: string): Record<string, unknown> =>
  /gpt-oss/i.test(model) ? { reasoning_effort: "low" } : {};

/** Called before each wait on the provider's rate limit, with the wait in whole seconds. */
export type OnRateLimitWait = (seconds: number) => void;

/** Run one provider request with the review's retry rules (top of this file). */
export const callWithRetries = async <T>(
  request: () => Promise<T>,
  {
    signal,
    operation,
    onWait,
    switchOnRateLimit = false,
  }: {
    signal: AbortSignal;
    operation: string;
    onWait?: OnRateLimitWait;
    /** A backup is available: a rate limit throws ProviderBusyError instead of waiting. */
    switchOnRateLimit?: boolean;
  }
): Promise<T> => {
  let rateWaits = 0;
  let retries = 0;
  for (;;) {
    try {
      return await request();
    } catch (error) {
      if (signal.aborted) throw error;
      let waitMs: number;
      const rateLimited = isRateLimited(error);
      if (rateLimited && switchOnRateLimit) throw new ProviderBusyError(retryAfterMs(error));
      if (rateLimited && exceedsPerMinuteLimit(error)) {
        throw error; // can never fit: fails like any other request error
      }
      const askedMs = rateLimited ? retryAfterMs(error) : null;
      if (askedMs !== null && askedMs > reviewLimits.rateLimitMaxWaitMs()) {
        console.warn(`[ai-service] ${operation}: provider usage limit reached; it asks for ${Math.ceil(askedMs / 1000)} s, more than the review waits`);
        throw new ProviderQuotaError(askedMs);
      }
      if (rateLimited && rateWaits < reviewLimits.rateLimitWaits()) {
        rateWaits++;
        const maxWait = reviewLimits.rateLimitMaxWaitMs();
        waitMs = Math.min(Math.max(askedMs ?? 20_000, 1_000), maxWait);
        const seconds = Math.ceil(waitMs / 1000);
        console.warn(`[ai-service] ${operation}: provider rate limit; waiting ${seconds} s (wait ${rateWaits} of ${reviewLimits.rateLimitWaits()})`);
        onWait?.(seconds);
      } else if (!rateLimited && isTransient(error) && retries < reviewLimits.llmMaxRetries()) {
        waitMs = Math.min(retryAfterMs(error) ?? 500 * 2 ** retries, 8_000);
        retries++;
      } else {
        throw error;
      }
      await reviewLlm.sleep(waitMs, signal);
      if (signal.aborted) throw new ReviewAbortedError();
    }
  }
};

export type ProviderId = "primary" | "backup";
/** Why calls moved: the primary was rate limited ("busy") or failed ("error"); back on the primary ("recovered"). */
export type SwitchReason = "busy" | "error" | "recovered";

/** Which provider a review's calls go to (one per run; see the top of this file). */
export interface ProviderRoute {
  /** The backup the user allowed for this review; null: the primary only. */
  backup: { model: string; label: string; reasoningEffort: string | null } | null;
  /** The primary is not tried before this time (ms since epoch). */
  primaryRestUntil: number;
  restReason: "busy" | "error";
  /** Provider of the latest call; a change is announced with onSwitch. */
  current: ProviderId;
  /** Calls each provider answered. */
  answered: Record<ProviderId, number>;
  /** Model that answered the latest call. */
  lastModel: string;
  onSwitch?: (to: ProviderId, reason: SwitchReason) => void;
}

export const createProviderRoute = ({
  allowBackup,
  onSwitch,
}: {
  allowBackup: boolean;
  onSwitch?: (to: ProviderId, reason: SwitchReason) => void;
}): ProviderRoute => {
  const config = allowBackup ? backupLlm() : null;
  return {
    backup: config ? { model: config.model, label: config.label, reasoningEffort: config.reasoningEffort } : null,
    primaryRestUntil: 0,
    restReason: "busy",
    current: "primary",
    answered: { primary: 0, backup: 0 },
    lastModel: XAI_MODEL,
    onSwitch,
  };
};

/** The primary rests this long after a failure (not a rate limit) before it is tried again. */
const PRIMARY_REST_AFTER_ERROR_MS = 60_000;
const PRIMARY_REST_MIN_MS = 5_000;
/** Output budget of a backup JSON call (its per-minute budget is large; room for reasoning). */
const BACKUP_JSON_MIN_TOKENS = 8_192;

const requestParams = (
  provider: ProviderId,
  route: ProviderRoute | undefined,
  { system, user, maxTokens }: { system: string; user: string; maxTokens: number },
  kind: "json" | "stream"
): Record<string, unknown> => {
  const messages = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  if (provider === "primary" || !route?.backup) {
    return { model: XAI_MODEL, messages, temperature: 0.2, max_tokens: maxTokens, ...providerExtras(XAI_MODEL) };
  }
  const backup = route.backup;
  return {
    model: backup.model,
    messages,
    temperature: 0.2,
    max_tokens: kind === "json" ? Math.max(maxTokens, BACKUP_JSON_MIN_TOKENS) : maxTokens,
    ...(backup.reasoningEffort ? { reasoning_effort: backup.reasoningEffort } : {}),
  };
};

const completeOn = (provider: ProviderId) => (provider === "backup" ? reviewLlm.completeBackup : reviewLlm.complete);

/**
 * Run one call on the route's providers (top of this file). `canSwitch`
 * says whether a failed primary call may still be repeated on the backup.
 */
const onProviders = async <T>(
  route: ProviderRoute | undefined,
  signal: AbortSignal,
  operation: string,
  attempt: (provider: ProviderId, switchOnRateLimit: boolean) => Promise<T>,
  canSwitch: () => boolean
): Promise<T> => {
  const run = async (provider: ProviderId, reason: SwitchReason): Promise<T> => {
    if (route && route.current !== provider) {
      route.current = provider;
      route.onSwitch?.(provider, reason);
    }
    const result = await attempt(provider, provider === "primary" && Boolean(route?.backup));
    if (route) {
      route.answered[provider]++;
      route.lastModel = provider === "backup" && route.backup ? route.backup.model : XAI_MODEL;
    }
    return result;
  };
  if (!route?.backup) return run("primary", "recovered");
  if (Date.now() < route.primaryRestUntil) return run("backup", route.restReason);
  try {
    return await run("primary", "recovered");
  } catch (error) {
    if (signal.aborted || error instanceof ReviewAbortedError) throw error;
    const busy = error instanceof ProviderQuotaError;
    if (!(busy || isLlmUnavailableError(error)) || !canSwitch()) throw error;
    const restMs = busy
      ? Math.max((error as ProviderQuotaError).retryAfterMs ?? PRIMARY_REST_AFTER_ERROR_MS, PRIMARY_REST_MIN_MS)
      : PRIMARY_REST_AFTER_ERROR_MS;
    route.primaryRestUntil = Date.now() + restMs;
    route.restReason = busy ? "busy" : "error";
    console.warn(
      `[ai-service] ${operation}: main AI provider ${busy ? "rate limited" : "failed"}; using ${route.backup.label} (main provider rests ${Math.ceil(restMs / 1000)} s)`
    );
    return run("backup", route.restReason);
  }
};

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
type CallInput = {
  system: string;
  user: string;
  maxTokens: number;
  signal: AbortSignal;
  operation: string;
  onWait?: OnRateLimitWait;
  /** The review's providers; without it, the primary only. */
  route?: ProviderRoute;
};

/**
 * A reply that was cut off, empty, not JSON or not the asked-for shape is
 * asked for once more on the same provider before the call counts as failed:
 * models slip now and then, and one slip would otherwise send a whole paper
 * to the fallback read.
 */
export const UNUSABLE_REPLY_RETRIES = 1;

const isUnusableReply = (error: unknown) =>
  isLlmUnavailableError(error) && (error.reason === "malformed_content" || error.reason === "empty_content");

export const completeJson = async <S extends z.ZodTypeAny>(schema: S, input: CallInput): Promise<z.infer<S>> =>
  onProviders(
    input.route,
    input.signal,
    input.operation,
    async (provider, switchOnRateLimit) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await completeJsonOn(provider, switchOnRateLimit, schema, input);
        } catch (error) {
          if (attempt >= UNUSABLE_REPLY_RETRIES || !isUnusableReply(error) || input.signal.aborted) throw error;
          console.warn(`[ai-service] ${input.operation}${provider === "backup" ? " (backup)" : ""}: unusable reply; asking once more`);
        }
      }
    },
    () => true
  );

const completeJsonOn = async <S extends z.ZodTypeAny>(
  provider: ProviderId,
  switchOnRateLimit: boolean,
  schema: S,
  { system, user, maxTokens, signal, operation: baseOperation, onWait, route }: CallInput
): Promise<z.infer<S>> => {
  const operation = provider === "backup" ? `${baseOperation} (backup)` : baseOperation;
  const params = requestParams(provider, route, { system, user, maxTokens }, "json");
  const send = (body: Record<string, unknown>) =>
    callWithRetries(() => completeOn(provider)(body, requestOptions(signal)), { signal, operation, onWait, switchOnRateLimit });

  let response: any;
  try {
    try {
      response = await send({ ...params, response_format: { type: "json_object" } });
    } catch (error) {
      if ((error as { status?: number })?.status !== 400 || signal.aborted) throw error;
      response = await send(params);
    }
  } catch (error) {
    if (signal.aborted || error instanceof ReviewAbortedError) throw new ReviewAbortedError();
    if (error instanceof ProviderQuotaError) throw error;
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
export const streamMarkdown = async (input: CallInput & { onToken: (text: string) => void }): Promise<string> => {
  let streamed = false;
  const onToken = (text: string) => {
    streamed = true;
    input.onToken(text);
  };
  return onProviders(
    input.route,
    input.signal,
    input.operation,
    (provider, switchOnRateLimit) => streamMarkdownOn(provider, switchOnRateLimit, { ...input, onToken }),
    // Text the client already has cannot be taken back: only a section that streamed nothing moves.
    () => !streamed
  );
};

const streamMarkdownOn = async (
  provider: ProviderId,
  switchOnRateLimit: boolean,
  { system, user, maxTokens, signal, operation: baseOperation, onToken, onWait, route }: CallInput & { onToken: (text: string) => void }
): Promise<string> => {
  const operation = provider === "backup" ? `${baseOperation} (backup)` : baseOperation;
  const idle = new AbortController();
  let idleTimer: NodeJS.Timeout | undefined;
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idle.abort(), timeouts.llmStreamIdleMs());
  };
  const combined = AbortSignal.any([signal, idle.signal]);
  let text = "";

  try {
    // Starting the stream may wait on the rate limit; the idle watchdog starts after it.
    const stream = await callWithRetries(
      () =>
        completeOn(provider)(
          { ...requestParams(provider, route, { system, user, maxTokens }, "stream"), stream: true },
          requestOptions(combined)
        ),
      { signal, operation, onWait, switchOnRateLimit }
    );
    armIdle();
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
    if (signal.aborted || error instanceof ReviewAbortedError) throw new ReviewAbortedError();
    if (isLlmUnavailableError(error) || error instanceof ProviderQuotaError) throw error;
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
