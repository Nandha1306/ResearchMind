import OpenAI from "openai";

/**
 * The backup AI provider of the literature review (Phase 6): any
 * OpenAI-compatible endpoint, by default Google Gemini's. Optional: without
 * BACKUP_LLM_API_KEY and BACKUP_LLM_MODEL there is no backup and nothing
 * changes. A review uses it only when its user allowed it for that review
 * (allowBackupProvider), because the papers' text then goes to that provider.
 *
 * Read on each use (tests and a changed .env after a restart see the current
 * values); the client is reused while the key and URL stay the same.
 */

/** Gemini's OpenAI-compatible endpoint (the default). */
export const GEMINI_OPENAI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/";

const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high"] as const;

export interface BackupLlmConfig {
  model: string;
  /** Shown to users ("Google Gemini"). */
  label: string;
  baseURL: string;
  /** Sent as reasoning_effort when set (BACKUP_LLM_REASONING_EFFORT). */
  reasoningEffort: string | null;
  client: OpenAI;
}

let cachedClient: { apiKey: string; baseURL: string; client: OpenAI } | null = null;
const warned = new Set<string>();
const warnOnce = (key: string, message: string) => {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[ai-service] ${message}`);
};

/** The configured backup provider, or null when there is none. */
export const backupLlm = (): BackupLlmConfig | null => {
  const apiKey = process.env.BACKUP_LLM_API_KEY?.trim();
  if (!apiKey) return null;
  const model = process.env.BACKUP_LLM_MODEL?.trim();
  if (!model) {
    warnOnce("model", "BACKUP_LLM_API_KEY is set but BACKUP_LLM_MODEL is not: the backup AI provider is off");
    return null;
  }
  const baseURL = process.env.BACKUP_LLM_BASE_URL?.trim() || GEMINI_OPENAI_BASE_URL;
  let reasoningEffort = process.env.BACKUP_LLM_REASONING_EFFORT?.trim() || null;
  if (reasoningEffort && !(REASONING_EFFORTS as readonly string[]).includes(reasoningEffort)) {
    warnOnce("effort", `BACKUP_LLM_REASONING_EFFORT must be one of ${REASONING_EFFORTS.join(", ")}; ignored`);
    reasoningEffort = null;
  }
  if (!cachedClient || cachedClient.apiKey !== apiKey || cachedClient.baseURL !== baseURL) {
    cachedClient = { apiKey, baseURL, client: new OpenAI({ apiKey, baseURL }) };
  }
  const label =
    process.env.BACKUP_LLM_LABEL?.trim().slice(0, 60) ||
    (baseURL.includes("generativelanguage.googleapis.com") ? "Google Gemini" : "the backup AI provider");
  return { model, label, baseURL, reasoningEffort, client: cachedClient.client };
};
