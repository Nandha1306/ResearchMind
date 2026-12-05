import { Schema, model, Document } from "mongoose";

export type ReviewRunStatus = "completed" | "failed";

export interface IReviewPaper {
  paperId: string;
  documentId: string;
  fileTitle: string;
  label: string;
  /** full: whole paper read; capped: first REVIEW_PAPER_MAX_CHARS read; partial: fallback read. */
  coverage: "full" | "capped" | "partial";
  /** The card came from the papercards store (no LLM call). */
  cached: boolean;
  /** Which AI provider read the paper: the main one, the backup (e.g. Google Gemini) or both. */
  readBy: "primary" | "backup" | "both";
  card: Record<string, unknown>;
}

export interface ISkippedPaper {
  documentId: string;
  title: string;
  reason: string;
  message: string;
}

export interface IReviewTheme {
  name: string;
  description: string;
  paperIds: string[];
}

export interface ICitationReport {
  /** Paper ids the model cited that are not in the review (removed). */
  removed: string[];
  /** Theme sections that cite none of their own papers. */
  sectionsWithoutCitations: string[];
  /** Quotes dropped because they do not appear in the paper's text. */
  droppedQuotes: number;
}

/**
 * A literature review run (Phase 6). Private to its user, like Q&A history
 * and agent runs (SEC-023): listed and read only by { workspaceId, userId }.
 * A run the client abandoned (disconnect) is never stored; a failed run is
 * stored with its error code and no review.
 */
export interface IReviewRun extends Document {
  workspaceId: string;
  userId: string;
  title: string;
  focus: string | null;
  documentIds: string[];
  status: ReviewRunStatus;
  errorCode: string | null;
  papers: IReviewPaper[];
  skippedPapers: ISkippedPaper[];
  themes: IReviewTheme[];
  markdown: string;
  citationReport: ICitationReport;
  llmCalls: number;
  aiModel: string;
  /** The user allowed the backup AI provider for this review (the papers' text may go there). */
  allowBackupProvider: boolean;
  /** The backup's model and name when it read or wrote any part of the review; else null. */
  backupModel: string | null;
  backupLabel: string | null;
  backupCalls: number;
  durationMs: number;
  createdAt: Date;
  updatedAt: Date;
}

const reviewRunSchema = new Schema<IReviewRun>(
  {
    workspaceId: { type: String, required: true },
    userId: { type: String, required: true },
    title: { type: String, required: true, maxlength: 400 },
    focus: { type: String, default: null, maxlength: 300 },
    documentIds: { type: [String], default: [] },
    status: { type: String, enum: ["completed", "failed"], required: true },
    errorCode: { type: String, default: null },
    papers: {
      type: [
        new Schema<IReviewPaper>(
          {
            paperId: { type: String, required: true, maxlength: 10 },
            documentId: { type: String, required: true },
            fileTitle: { type: String, default: "" },
            label: { type: String, default: "" },
            coverage: { type: String, enum: ["full", "capped", "partial"], required: true },
            cached: { type: Boolean, default: false },
            readBy: { type: String, enum: ["primary", "backup", "both"], default: "primary" },
            card: { type: Schema.Types.Mixed, default: {} },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    skippedPapers: {
      type: [
        new Schema<ISkippedPaper>(
          {
            documentId: { type: String, required: true },
            title: { type: String, default: "" },
            reason: { type: String, required: true },
            message: { type: String, default: "" },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    themes: {
      type: [
        new Schema<IReviewTheme>(
          {
            name: { type: String, required: true },
            description: { type: String, default: "" },
            paperIds: { type: [String], default: [] },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    markdown: { type: String, default: "" },
    citationReport: {
      removed: { type: [String], default: [] },
      sectionsWithoutCitations: { type: [String], default: [] },
      droppedQuotes: { type: Number, default: 0 },
    },
    llmCalls: { type: Number, default: 0 },
    aiModel: { type: String, required: true },
    allowBackupProvider: { type: Boolean, default: false },
    backupModel: { type: String, default: null },
    backupLabel: { type: String, default: null, maxlength: 60 },
    backupCalls: { type: Number, default: 0 },
    durationMs: { type: Number, default: 0 },
  },
  { timestamps: true }
);

// Per-user, newest-first history page (same shape as the agent run index).
reviewRunSchema.index({ workspaceId: 1, userId: 1, createdAt: -1, _id: -1 });

export const ReviewRun = model<IReviewRun>("ReviewRun", reviewRunSchema);
