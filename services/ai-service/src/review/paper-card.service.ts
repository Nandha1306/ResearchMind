import crypto from "crypto";
import { XAI_MODEL } from "../config/grok";
import { isLlmUnavailableError } from "../errors/llm.error";
import { describeErrorForLog } from "../../../../packages/shared/errors/safe-error";
import { PaperCard as PaperCardModel } from "../models/PaperCard";
import { MERGE_NOTES_CHARS, PAPER_CARD_PROMPT_VERSION, reviewLimits } from "./review.config";
import { backupLlm } from "../config/backup-llm";
import { completeJson, type OnRateLimitWait, type ProviderRoute } from "./review.llm";
import { paperCardSchema, type PaperCard } from "./review.schemas";
import { buildCardPrompt, buildMergePrompt, buildPartNotesPrompt, dataBlock, notesForPrompt, paperBlock } from "./review.prompts";
import { PaperSkippedError, readPaperText, splitIntoParts } from "./paper-reader";
import { completeCard, verifyQuotes, type Coverage } from "./review-format";

/**
 * One paper card for the literature review (Phase 6).
 *
 *   1. Read the paper's text (up to REVIEW_PAPER_MAX_CHARS).
 *   2. Reuse a stored card for exactly this text, prompt version and model.
 *   3. Otherwise read it IN FULL: split it into parts (REVIEW_PART_CHARS),
 *      take notes from each part (one LLM call each), merge the notes into
 *      one card (one call). A paper that fits in one part takes one call.
 *      The card is stored for later reviews.
 *   4. If the full read fails (an LLM call fails after its retries), or the
 *      run has used its share of time for full reads, FALL BACK to one call
 *      on the first REVIEW_FALLBACK_CHARS characters. That card is marked
 *      "partial" and is not stored.
 *   5. If the fallback fails too, the paper is skipped (PaperSkippedError).
 *
 * Quotes are kept only if they really appear in the text that was read.
 * A missing year or venue is filled in from the paper's arXiv identifier, and
 * accents split off their letters by the PDF text are put back (completeCard).
 */

/** Which AI provider read a paper: the main one, the backup, or both (some calls each). */
export type ReadBy = "primary" | "backup" | "both";

export interface PaperCardResult {
  readBy: ReadBy;
  documentId: string;
  fileTitle: string;
  card: PaperCard;
  coverage: Coverage;
  cached: boolean;
  llmCalls: number;
  droppedQuotes: number;
}

export interface BuildPaperCardInput {
  workspaceId: string;
  paperId: string;
  documentId: string;
  nonce: string;
  signal: AbortSignal;
  /** False once the run has used its share of time for full reads: go straight to the fallback. */
  allowFullRead: boolean;
  /** Progress of a full read: part `part` of `parts` is being read. */
  onPart?: (part: number, parts: number) => void;
  /** The fallback read (first REVIEW_FALLBACK_CHARS characters) is starting. */
  onFallback?: () => void;
  /** A call waits on the provider's rate limit for `seconds`. */
  onWait?: OnRateLimitWait;
  /** The review's providers (the backup only when its user allowed it). */
  route?: ProviderRoute;
}

/** The papercards store (a property so tests can replace it). */
export const paperCardStore = {
  find: async (key: Record<string, unknown>): Promise<{ card: PaperCard; llmCalls: number } | null> => {
    const found = await PaperCardModel.findOneAndUpdate(key, { $set: { lastUsedAt: new Date() } }, { returnDocument: "after" }).lean();
    return found ? { card: paperCardSchema.parse(found.card), llmCalls: found.llmCalls ?? 0 } : null;
  },
  save: async (doc: Record<string, unknown>): Promise<void> => {
    await PaperCardModel.create(doc);
  },
};

const sha256 = (text: string) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

const withVerifiedQuotes = (card: PaperCard, text: string) => {
  const { kept, dropped } = verifyQuotes(card.quotes, text);
  return { card: completeCard({ ...card, quotes: kept }, text), dropped };
};

/** Read the text in parts and merge the notes into one card. */
const fullRead = async (text: string, input: BuildPaperCardInput, counter: { calls: number }) => {
  const parts = splitIntoParts(text, reviewLimits.partChars());
  const cardTokens = reviewLimits.cardMaxTokens();
  const onWait = input.onWait;
  if (parts.length === 1) {
    input.onPart?.(1, 1);
    counter.calls++;
    const card = await completeJson(paperCardSchema, {
      system: buildCardPrompt(input.nonce, "whole"),
      user: paperBlock(input.nonce, input.paperId, 1, 1, parts[0]),
      maxTokens: cardTokens,
      signal: input.signal,
      operation: "review paper card",
      onWait,
      route: input.route,
    });
    return card;
  }

  const notes: PaperCard[] = [];
  for (let i = 0; i < parts.length; i++) {
    input.onPart?.(i + 1, parts.length);
    counter.calls++;
    notes.push(
      await completeJson(paperCardSchema, {
        system: buildPartNotesPrompt(input.nonce),
        user: paperBlock(input.nonce, input.paperId, i + 1, parts.length, parts[i]),
        maxTokens: reviewLimits.notesMaxTokens(),
        signal: input.signal,
        operation: "review part notes",
        onWait,
        route: input.route,
      })
    );
  }
  counter.calls++;
  return completeJson(paperCardSchema, {
    system: buildMergePrompt(input.nonce),
    user: dataBlock(input.nonce, `notes of ${input.paperId}`, notesForPrompt(notes, MERGE_NOTES_CHARS)),
    maxTokens: cardTokens,
    signal: input.signal,
    operation: "review merge notes",
    onWait,
    route: input.route,
  });
};

export const buildPaperCard = async (input: BuildPaperCardInput): Promise<PaperCardResult> => {
  const fallbackChars = reviewLimits.fallbackChars();
  const paper = await readPaperText(
    input.documentId,
    input.workspaceId,
    input.allowFullRead ? reviewLimits.paperMaxChars() : fallbackChars,
    input.signal
  );
  const base = { documentId: paper.documentId, fileTitle: paper.title };
  const counter = { calls: 0 };
  // Who answered this paper's calls (from the route's counters).
  const answeredBefore = { ...(input.route?.answered ?? { primary: 0, backup: 0 }) };
  const readBy = (): ReadBy => {
    const now = input.route?.answered ?? answeredBefore;
    const backup = now.backup > answeredBefore.backup;
    return backup ? (now.primary > answeredBefore.primary ? "both" : "backup") : "primary";
  };

  if (input.allowFullRead) {
    const key = {
      workspaceId: input.workspaceId,
      documentId: paper.documentId,
      textHash: sha256(paper.text),
      readChars: paper.text.length,
      promptVersion: PAPER_CARD_PROMPT_VERSION,
    };
    const coverage: Coverage = paper.totalChars > paper.text.length ? "capped" : "full";

    // A card is stored under the model that wrote it. One made by the backup
    // is reused too (that sends nothing to any provider).
    const backupModel = backupLlm()?.model ?? null;
    const models = backupModel && backupModel !== XAI_MODEL ? [XAI_MODEL, backupModel] : [XAI_MODEL];
    for (const aiModel of models) {
      const stored = await paperCardStore.find({ ...key, aiModel }).catch((error) => {
        console.warn("[ai-service] Paper card lookup failed; reading the paper:", describeErrorForLog(error));
        return null;
      });
      if (stored) {
        const storedBy: ReadBy = aiModel === XAI_MODEL ? "primary" : "backup";
        return { ...base, card: completeCard(stored.card, paper.text), coverage, cached: true, llmCalls: 0, droppedQuotes: 0, readBy: storedBy };
      }
    }

    try {
      const merged = await fullRead(paper.text, input, counter);
      const { card, dropped } = withVerifiedQuotes(merged, paper.text);
      await paperCardStore
        .save({
          ...key,
          aiModel: input.route?.lastModel ?? XAI_MODEL,
          totalChars: paper.totalChars,
          coverage,
          card,
          llmCalls: counter.calls,
          lastUsedAt: new Date(),
        })
        .catch((error) => {
          // A duplicate key means another review stored the same card first: fine.
          if ((error as { code?: number })?.code !== 11000) {
            console.warn("[ai-service] Could not store a paper card:", describeErrorForLog(error));
          }
        });
      return { ...base, card, coverage, cached: false, llmCalls: counter.calls, droppedQuotes: dropped, readBy: readBy() };
    } catch (error) {
      if (!isLlmUnavailableError(error)) throw error; // aborts and unexpected errors
      console.warn(`[ai-service] Full read of ${input.paperId} failed (${error.reason}); using the ${fallbackChars}-character fallback`);
    }
  }

  try {
    const beginning = paper.text.slice(0, fallbackChars);
    input.onFallback?.();
    counter.calls++;
    const raw = await completeJson(paperCardSchema, {
      system: buildCardPrompt(input.nonce, "beginning"),
      user: paperBlock(input.nonce, input.paperId, 1, 1, beginning),
      maxTokens: reviewLimits.cardMaxTokens(),
      signal: input.signal,
      operation: "review fallback card",
      onWait: input.onWait,
      route: input.route,
    });
    const { card, dropped } = withVerifiedQuotes(raw, beginning);
    return { ...base, card, coverage: "partial", cached: false, llmCalls: counter.calls, droppedQuotes: dropped, readBy: readBy() };
  } catch (error) {
    if (isLlmUnavailableError(error)) throw new PaperSkippedError("llm_failed");
    throw error;
  }
};
