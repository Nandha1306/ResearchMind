import { readBoundedIntEnv } from "../../../../packages/shared/config/bounded-env";

/**
 * Limits of one literature review (Phase 6). Read on each use so tests can
 * change them without reloading modules; invalid values fall back to the
 * defaults with a one-time warning (packages/shared/config/bounded-env.ts).
 *
 * The defaults fit a provider with a small per-minute token budget (Groq's
 * free tier: 8,000 tokens per minute, counting the input AND max_tokens of a
 * request): every request is sized to stay under it.
 *
 *   REVIEW_MAX_PAPERS            8       papers per review (at least 2)
 *   REVIEW_PAPER_MAX_CHARS       150000  characters read per paper (safety cap)
 *   REVIEW_PART_CHARS            16000   size of one part of a paper (one LLM call)
 *   REVIEW_FALLBACK_CHARS        20000   characters read when the full read fails
 *   REVIEW_MAX_THEMES            5       themes (sections) per review
 *   REVIEW_NOTES_MAX_TOKENS      2500    output tokens of one part-notes call
 *   REVIEW_CARD_MAX_TOKENS       2500    output tokens of a card call (whole paper,
 *                                        merge of the notes, fallback)
 *   REVIEW_JSON_MAX_TOKENS       3000    output tokens of the themes and frame calls
 *   REVIEW_SECTION_MAX_TOKENS    1200    output tokens of one theme section
 *   REVIEW_RUN_TIMEOUT_MS        600000  whole review (raise it on a small budget)
 *   REVIEW_LLM_MAX_RETRIES       3       retries of one call on 408 / 409 / 5xx /
 *                                        a lost connection
 *   REVIEW_RATE_LIMIT_WAITS      6       waits of one call on the provider's rate
 *                                        limit (429, or Groq's 413 "tokens per
 *                                        minute"), each as long as retry-after says
 *   REVIEW_RATE_LIMIT_MAX_WAIT_MS 65000  longest single wait
 *   REVIEW_FULL_READ_SHARE       60      % of the run time after which the
 *                                        remaining papers use the fallback
 *                                        read, to leave time for writing
 */
export const reviewLimits = {
  maxPapers: () => readBoundedIntEnv("REVIEW_MAX_PAPERS", 8, 2, 20),
  paperMaxChars: () => readBoundedIntEnv("REVIEW_PAPER_MAX_CHARS", 150_000, 10_000, 500_000),
  partChars: () => readBoundedIntEnv("REVIEW_PART_CHARS", 16_000, 5_000, 100_000),
  fallbackChars: () => readBoundedIntEnv("REVIEW_FALLBACK_CHARS", 20_000, 2_000, 50_000),
  maxThemes: () => readBoundedIntEnv("REVIEW_MAX_THEMES", 5, 2, 8),
  notesMaxTokens: () => readBoundedIntEnv("REVIEW_NOTES_MAX_TOKENS", 2_500, 512, 16_384),
  cardMaxTokens: () => readBoundedIntEnv("REVIEW_CARD_MAX_TOKENS", 2_500, 512, 16_384),
  jsonMaxTokens: () => readBoundedIntEnv("REVIEW_JSON_MAX_TOKENS", 3_000, 512, 16_384),
  sectionMaxTokens: () => readBoundedIntEnv("REVIEW_SECTION_MAX_TOKENS", 1_200, 256, 8_192),
  runTimeoutMs: () => readBoundedIntEnv("REVIEW_RUN_TIMEOUT_MS", 600_000, 30_000, 1_800_000),
  llmMaxRetries: () => readBoundedIntEnv("REVIEW_LLM_MAX_RETRIES", 3, 0, 6),
  rateLimitWaits: () => readBoundedIntEnv("REVIEW_RATE_LIMIT_WAITS", 6, 0, 20),
  rateLimitMaxWaitMs: () => readBoundedIntEnv("REVIEW_RATE_LIMIT_MAX_WAIT_MS", 65_000, 1_000, 120_000),
  fullReadSharePercent: () => readBoundedIntEnv("REVIEW_FULL_READ_SHARE", 60, 10, 100),
};

/**
 * Bump when a card prompt or the card schema changes: stored paper cards made
 * by an older version are then no longer reused (papercards cache key).
 *   2: numbers keep their model/dataset/metric labels (unclear table numbers
 *      are left out), training and evaluation data are kept apart, and the
 *      year is not taken from an arXiv stamp (completeCard does that).
 */
export const PAPER_CARD_PROMPT_VERSION = 2;

/** Page size used to read a paper from document-service (its maximum). */
export const DOCUMENT_TEXT_PAGE_CHARS = 50_000;

/** Stored paper cards unused for this long are removed (MongoDB TTL index). */
export const PAPER_CARD_TTL_SECONDS = 90 * 24 * 60 * 60;

/*
 * How much card text the later passes receive, in characters (JSON included).
 * The card fields are shortened evenly to fit, so a prompt stays the same size
 * whatever the number of papers (see compactCards in review.prompts.ts).
 */
/** Cards of one theme, for its section. */
export const SECTION_CARDS_CHARS = 14_000;
/** All cards, for the themes call and for the frame call. */
export const BRIEF_CARDS_CHARS = 10_000;
/** The notes of all parts of one paper, for the merge call. */
export const MERGE_NOTES_CHARS = 16_000;
/** The theme sections, for the frame call (an excerpt of each). */
export const FRAME_SECTIONS_CHARS = 4_000;
