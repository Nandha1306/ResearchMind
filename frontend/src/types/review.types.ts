/**
 * Literature review (Phase 6) as the client sees it: the live event stream of
 * POST /api/ai/generate-review and the stored reviews.
 * Server reference: docs/reference/api.md §5c and §6 (ReviewRun).
 */

/** How much of a paper its card was made from. */
export type ReviewCoverage = "full" | "capped" | "partial";

export type ReviewStatus = "completed" | "failed";

/** Which AI provider read a paper: the main one, the backup (e.g. Google Gemini) or both. */
export type ReviewReadBy = "primary" | "backup" | "both";

export type PaperSkipReason =
  | "not_found"
  | "deleted"
  | "forbidden"
  | "not_a_paper"
  | "empty_text"
  | "unavailable"
  | "llm_failed";

export interface ReviewTheme {
  key: string;
  name: string;
  description: string;
  paperIds: string[];
}

export interface CitationReport {
  /** Paper ids the model cited that were not in the review (removed from the text). */
  removed: string[];
  /** Theme sections that cite no paper. */
  sectionsWithoutCitations: string[];
  /** Quotes dropped because they were not found in the paper's text. */
  droppedQuotes: number;
}

export interface SkippedPaper {
  documentId: string;
  title: string;
  reason: PaperSkipReason | string;
  message: string;
}

/** A paper card as stored on a review. */
export interface ReviewPaperCard {
  title: string;
  authors: string[];
  year: string;
  venue: string;
  problem: string;
  method: string;
  dataset: string;
  results: string;
  advantages: string;
  limitations: string;
  quotes: string[];
}

export interface ReviewRecordPaper {
  paperId: string;
  documentId: string;
  fileTitle: string;
  label: string;
  coverage: ReviewCoverage;
  cached: boolean;
  /** Missing on reviews stored before the backup provider existed: "primary". */
  readBy?: ReviewReadBy;
  /** Only in GET /api/ai/reviews/:reviewId. */
  card?: ReviewPaperCard;
}

/** A stored review. The list route leaves out `markdown` and the cards. */
export interface ReviewRecord {
  _id: string;
  workspaceId: string;
  title: string;
  focus: string | null;
  documentIds: string[];
  status: ReviewStatus;
  errorCode: string | null;
  papers: ReviewRecordPaper[];
  skippedPapers: SkippedPaper[];
  themes: Array<{ name: string; description: string; paperIds: string[] }>;
  markdown?: string;
  citationReport: CitationReport | null;
  llmCalls: number;
  aiModel: string;
  allowBackupProvider?: boolean;
  /** The backup's model and name when it read or wrote part of the review. */
  backupModel?: string | null;
  backupLabel?: string | null;
  durationMs: number;
  createdAt: string;
}

export interface ReviewPage {
  data: ReviewRecord[];
  meta: { limit: number; nextCursor: string | null; hasMore: boolean };
}

/** Events of the review stream (`: ping` heartbeats are ignored). */
export type ReviewStreamEvent =
  | { type: "start"; title: string; papers: Array<{ paperId: string; documentId: string }> }
  | { type: "paper_start"; paperId: string }
  | { type: "paper_progress"; paperId: string; part: number; parts: number; fallback: boolean }
  | {
      type: "paper_done";
      paperId: string;
      ok: true;
      title: string;
      authors: string[];
      year: string | null;
      coverage: ReviewCoverage;
      cached: boolean;
      readBy: ReviewReadBy;
    }
  | { type: "paper_done"; paperId: string; ok: false; reason: string; message: string }
  | { type: "stage"; stage: "themes" | "frame" }
  /** The AI provider's per-minute limit was reached; the review waits `seconds` and tries again. */
  | { type: "rate_limited"; seconds: number; paperId: string | null }
  /** Calls moved to the backup provider (the main one is busy or failed), or back ("recovered"). */
  | { type: "provider_switch"; provider: "primary" | "backup"; label: string | null; reason: "busy" | "error" | "recovered"; paperId: string | null }
  | { type: "themes"; themes: ReviewTheme[]; labels: Record<string, string> }
  | { type: "section_start"; key: string; title: string }
  | { type: "token"; key: string; text: string }
  | { type: "section_done"; key: string }
  /** `retryAfterSeconds`: LLM_QUOTA_EXCEEDED only, when the provider said how long to wait. */
  | { type: "error"; code: string; message: string; retryAfterSeconds?: number | null }
  | {
      type: "done";
      reviewId: string | null;
      status: "completed";
      title: string;
      markdown: string;
      citationReport: CitationReport;
      skippedPapers: SkippedPaper[];
    }
  | { type: "done"; reviewId: string | null; status: "failed" };
