import { z } from "zod";

const workspaceIdSchema = z
  .string()
  .regex(/^[a-f0-9]{24}$/i, "Invalid workspace ID");

/** Questions are trimmed; whitespace-only or oversized queries are rejected. */
export const MAX_QUERY_LENGTH = 2000;

/** Must match the retrieval clamp in ai-service (query.service MAX_TOP_K). */
export const MAX_TOP_K = 10;

const querySchema = (requiredMessage: string) =>
  z
    .string()
    .trim()
    .min(1, requiredMessage)
    .max(MAX_QUERY_LENGTH, `Query cannot exceed ${MAX_QUERY_LENGTH} characters`);

const topKSchema = z.number().int().min(1).max(MAX_TOP_K).optional().default(5);

export const semanticSearchSchema = z.object({
  workspaceId: workspaceIdSchema,
  query: querySchema("Search query is required"),
  topK: topKSchema,
});

export const ragQuerySchema = z.object({
  workspaceId: workspaceIdSchema,
  query: querySchema("Question query is required"),
  topK: topKSchema,
  sessionId: z.string().max(100).optional(),
});

/** Longest agent instruction (Phase 5). */
export const MAX_AGENT_INSTRUCTION_LENGTH = 2000;

/** POST /api/ai/agent: one natural-language instruction for the AI agent. */
export const agentRunSchema = z.object({
  workspaceId: workspaceIdSchema,
  instruction: z
    .string()
    .trim()
    .min(3, "Instruction must contain at least 3 characters")
    .max(MAX_AGENT_INSTRUCTION_LENGTH, `Instruction cannot exceed ${MAX_AGENT_INSTRUCTION_LENGTH} characters`),
});

/**
 * POST /api/ai/agent/runs/:runId/approve: optionally only some of the
 * proposed actions (ids "a1", "a2", ...); omitted means all of them.
 */
export const agentApproveSchema = z.object({
  actionIds: z
    .array(z.string().regex(/^a\d{1,3}$/, "Invalid action id"))
    .min(1, "Select at least one action")
    .max(50)
    .optional(),
});

/**
 * Literature review (Phase 6). The number of papers is checked again against
 * REVIEW_MAX_PAPERS (default 8) by ai-service; this is the hard ceiling.
 */
export const MIN_REVIEW_PAPERS = 2;
export const MAX_REVIEW_PAPERS_CEILING = 20;
export const MAX_REVIEW_FOCUS_LENGTH = 300;

/** POST /api/ai/generate-review */
export const generateReviewSchema = z.object({
  workspaceId: workspaceIdSchema,
  documentIds: z
    .array(z.string().regex(/^[a-f0-9]{24}$/i, "Invalid document ID"))
    .min(MIN_REVIEW_PAPERS, `Select at least ${MIN_REVIEW_PAPERS} papers`)
    .max(MAX_REVIEW_PAPERS_CEILING, `Select at most ${MAX_REVIEW_PAPERS_CEILING} papers`)
    .refine((ids) => new Set(ids.map((value) => value.toLowerCase())).size === ids.length, "Each paper can be selected only once"),
  focus: z
    .string()
    .trim()
    .max(MAX_REVIEW_FOCUS_LENGTH, `Focus cannot exceed ${MAX_REVIEW_FOCUS_LENGTH} characters`)
    .regex(/^[^\u0000-\u001f\u007f]*$/, "Focus cannot contain control characters")
    .optional(),
  /** Allow the backup AI provider (e.g. Google Gemini) to read the papers if the main one is busy. Default false. */
  allowBackupProvider: z.boolean().optional(),
});

export const summarizeMeetingSchema = z.object({
  workspaceId: workspaceIdSchema,
  text: z
    .string()
    .trim()
    .min(10, "Meeting notes must contain at least 10 characters")
    .max(50000, "Meeting notes cannot exceed 50000 characters"),
});

/*
 * Model output for a meeting summary. LLMs routinely emit `null` for unknown
 * fields, omit empty lists or add extra keys; those are normalised (null ->
 * "" / [], extra keys dropped, empty action items removed) instead of failing
 * the whole summary. Wrong TYPES (e.g. an object where text is expected) are
 * still rejected.
 */
const modelText = z
  .string()
  .nullish()
  .transform((value) => (value ?? "").trim());

const modelTextList = z
  .array(z.string().nullish())
  .nullish()
  .transform((list) =>
    (list ?? []).map((item) => (item ?? "").trim()).filter((item) => item.length > 0)
  );

export const meetingSummarySchema = z.object({
  meeting_date: modelText,
  attendees: modelTextList,
  summary: modelText,
  decisions: modelTextList,
  action_items: z
    .array(
      z.object({
        task: modelText,
        assignee: modelText,
        due: modelText,
      })
    )
    .nullish()
    .transform((items) => (items ?? []).filter((item) => item.task.length > 0)),
  open_questions: modelTextList,
  next_meeting: modelText,
});
