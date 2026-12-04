import { Schema, model, Document } from "mongoose";
import { PAPER_CARD_TTL_SECONDS } from "../review/review.config";
import type { PaperCard as PaperCardData } from "../review/review.schemas";

/**
 * A stored paper card (Phase 6): the result of reading one paper in full
 * (parts -> notes -> merged card), reused by later reviews that include the
 * same paper. Reading a paper costs several LLM calls; reusing the card
 * costs none.
 *
 * The key is the exact text that was read: a card is reused only for the
 * same document, the same text (SHA-256 of the characters read), the same
 * number of characters read (REVIEW_PAPER_MAX_CHARS), the same card prompt
 * version and the same model. Changed text, a new prompt or another model
 * simply miss. Access is re-checked on every use: the text is always fetched
 * from document-service first (403/404/410 refuse it).
 *
 * Cards from the 20,000-character fallback read are never stored. Cards
 * unused for 90 days are removed by a TTL index. Shared by the members of the
 * workspace: a card holds only what the paper says, which they can read.
 */
export interface IPaperCard extends Document {
  workspaceId: string;
  documentId: string;
  textHash: string;
  readChars: number;
  totalChars: number;
  promptVersion: number;
  aiModel: string;
  coverage: "full" | "capped";
  card: PaperCardData;
  /** LLM calls it took to build the card (for the run's statistics). */
  llmCalls: number;
  lastUsedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const paperCardSchema = new Schema<IPaperCard>(
  {
    workspaceId: { type: String, required: true },
    documentId: { type: String, required: true },
    textHash: { type: String, required: true, maxlength: 64 },
    readChars: { type: Number, required: true },
    totalChars: { type: Number, required: true },
    promptVersion: { type: Number, required: true },
    aiModel: { type: String, required: true, maxlength: 200 },
    coverage: { type: String, enum: ["full", "capped"], required: true },
    card: { type: Schema.Types.Mixed, required: true },
    llmCalls: { type: Number, default: 0 },
    lastUsedAt: { type: Date, required: true, default: () => new Date() },
  },
  { timestamps: true }
);

paperCardSchema.index(
  { workspaceId: 1, documentId: 1, textHash: 1, readChars: 1, promptVersion: 1, aiModel: 1 },
  { unique: true, name: "paper_card_key" }
);
paperCardSchema.index({ lastUsedAt: 1 }, { expireAfterSeconds: PAPER_CARD_TTL_SECONDS, name: "paper_card_ttl" });

export const PaperCard = model<IPaperCard>("PaperCard", paperCardSchema);
