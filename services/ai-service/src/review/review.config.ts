import { readBoundedIntEnv } from "../../../../packages/shared/config/bounded-env";

/**
 * Limits of one literature review (Phase 6). Read on each use so tests can
 * change them without reloading modules; invalid values fall back to the
 * defaults with a one-time warning (packages/shared/config/bounded-env.ts).
 *
 *   REVIEW_MAX_PAPERS            8       papers per review (at least 2)
 *   REVIEW_PAPER_MAX_CHARS       150000  characters read per paper (safety cap)
 *   REVIEW_PART_CHARS            25000   size of one part of a paper (one LLM call)
 *   REVIEW_FALLBACK_CHARS        20000   characters read when the full read fails
 *   REVIEW_MAX_THEMES            5       themes (sections) per review
 *   REVIEW_JSON_MAX_TOKENS       4096    output tokens of a notes/card/themes/frame call
 *   REVIEW_SECTION_MAX_TOKENS    1200    output tokens of one theme section
 *   REVIEW_RUN_TIMEOUT_MS        600000  whole review
 *   REVIEW_LLM_MAX_RETRIES       3       retries of one LLM call on 429 / 5xx
 *                                        (the OpenAI SDK waits as the provider's
 *                                        retry-after header says)
 *   REVIEW_FULL_READ_SHARE       60      % of the run time after which the
 *                                        remaining papers use the fallback
 *                                        read, to leave time for writing
 */
export const reviewLimits = {
  maxPapers: () => readBoundedIntEnv("REVIEW_MAX_PAPERS", 8, 2, 20),
  paperMaxChars: () => readBoundedIntEnv("REVIEW_PAPER_MAX_CHARS", 150_000, 10_000, 500_000),
  partChars: () => readBoundedIntEnv("REVIEW_PART_CHARS", 25_000, 5_000, 100_000),
  fallbackChars: () => readBoundedIntEnv("REVIEW_FALLBACK_CHARS", 20_000, 2_000, 50_000),
  maxThemes: () => readBoundedIntEnv("REVIEW_MAX_THEMES", 5, 2, 8),
  jsonMaxTokens: () => readBoundedIntEnv("REVIEW_JSON_MAX_TOKENS", 4_096, 512, 16_384),
  sectionMaxTokens: () => readBoundedIntEnv("REVIEW_SECTION_MAX_TOKENS", 1_200, 256, 8_192),
  runTimeoutMs: () => readBoundedIntEnv("REVIEW_RUN_TIMEOUT_MS", 600_000, 30_000, 1_800_000),
  llmMaxRetries: () => readBoundedIntEnv("REVIEW_LLM_MAX_RETRIES", 3, 0, 6),
  fullReadSharePercent: () => readBoundedIntEnv("REVIEW_FULL_READ_SHARE", 60, 10, 100),
};

/**
 * Bump when a card prompt or the card schema changes: stored paper cards made
 * by an older version are then no longer reused (papercards cache key).
 */
export const PAPER_CARD_PROMPT_VERSION = 1;

/** Page size used to read a paper from document-service (its maximum). */
export const DOCUMENT_TEXT_PAGE_CHARS = 50_000;

/** Stored paper cards unused for this long are removed (MongoDB TTL index). */
export const PAPER_CARD_TTL_SECONDS = 90 * 24 * 60 * 60;
