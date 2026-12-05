import crypto from "crypto";
import { XAI_MODEL } from "../config/grok";
import { LLM_UNAVAILABLE_MESSAGE, isLlmUnavailableError } from "../errors/llm.error";
import { describeErrorForLog } from "../../../../packages/shared/errors/safe-error";
import type { ICitationReport, IReviewPaper, IReviewTheme, ISkippedPaper } from "../models/ReviewRun";
import { BRIEF_CARDS_CHARS, FRAME_SECTIONS_CHARS, SECTION_CARDS_CHARS, reviewLimits } from "./review.config";
import { completeJson, createProviderRoute, streamMarkdown, ReviewAbortedError, ProviderQuotaError } from "./review.llm";
import { backupLlm } from "../config/backup-llm";
import { frameSchema, themesSchema, type PaperCard } from "./review.schemas";
import { buildFramePrompt, buildSectionPrompt, buildThemesPrompt, cardsForPrompt, dataBlock, sectionExcerpts } from "./review.prompts";
import { buildPaperCard, type ReadBy } from "./paper-card.service";
import { PaperSkippedError } from "./paper-reader";
import {
  applyCitations,
  assembleReview,
  assignLabels,
  buildComparisonTable,
  buildReferences,
  escapeInline,
  yearOf,
  type ReviewPaper,
  type ReviewSection,
} from "./review-format";

/**
 * The literature review generator (Phase 6): read -> group -> write -> verify.
 *
 *   1. Paper cards, one paper after another (paper-card.service.ts: full read
 *      in parts with a 20,000-character fallback; stored cards are reused).
 *      Unreadable papers are skipped and reported; at least 2 must remain.
 *   2. Themes: one JSON call over the cards; ids are checked, every paper
 *      ends up in a theme.
 *   3. One streamed section per theme, written only from its papers' cards.
 *   4. Introduction, research gaps and conclusion: one JSON call.
 *   5. Server side, no LLM: [P#] -> citation labels (unknown ids removed),
 *      the comparison table, the references, the finished Markdown.
 *
 * LLM calls run one after another (provider per-minute token limits). A
 * client disconnect stops the run and nothing is stored (ISS-015 rule);
 * errors reach the client as fixed codes and messages.
 */

export type ReviewEventType =
  | "start"
  | "paper_start"
  | "paper_progress"
  | "paper_done"
  | "stage"
  | "themes"
  | "section_start"
  | "token"
  | "section_done"
  | "rate_limited"
  | "provider_switch"
  | "error"
  | "done";

export type ReviewErrorCode =
  | "REVIEW_NOT_ENOUGH_PAPERS"
  | "LLM_UNAVAILABLE"
  | "LLM_QUOTA_EXCEEDED"
  | "REVIEW_TIMEOUT"
  | "REVIEW_FAILED";

export const REVIEW_ERROR_MESSAGES: Record<ReviewErrorCode, string> = {
  REVIEW_NOT_ENOUGH_PAPERS:
    "At least two of the selected papers must be readable to write a review. See the papers marked as skipped, then try again.",
  LLM_UNAVAILABLE: LLM_UNAVAILABLE_MESSAGE,
  LLM_QUOTA_EXCEEDED:
    "The AI provider's usage limit has been reached. Papers read in full so far were saved, so a later attempt continues from them.",
  REVIEW_TIMEOUT: "The review took too long and was stopped. Try fewer or shorter papers.",
  REVIEW_FAILED: "The review stopped because of an unexpected error. Please try again.",
};

export interface ReviewInput {
  workspaceId: string;
  userId: string;
  documentIds: string[];
  focus: string | null;
  /** The user allows the backup AI provider for this review (its papers' text may go there). */
  allowBackupProvider?: boolean;
  emit: (event: ReviewEventType, data: unknown) => void;
  /** Aborted when the client disconnects. */
  signal: AbortSignal;
}

export interface ReviewResult {
  status: "completed" | "failed" | "aborted";
  errorCode: ReviewErrorCode | null;
  title: string;
  papers: IReviewPaper[];
  skippedPapers: ISkippedPaper[];
  themes: IReviewTheme[];
  markdown: string;
  citationReport: ICitationReport;
  llmCalls: number;
  aiModel: string;
  /** The user allowed the backup provider for this review. */
  allowBackupProvider: boolean;
  /** The backup's model and name when it read or wrote any part of the review; else null. */
  backupModel: string | null;
  backupLabel: string | null;
  /** Calls the backup answered. */
  backupCalls: number;
}

export const OTHER_THEME_NAME = "Other related work";
export const SINGLE_THEME_NAME = "Reviewed approaches";

/**
 * Themes as the review uses them (pure; exported for tests): ids normalised
 * and limited to the papers read, empty themes dropped, at most `maxThemes`,
 * and every paper in at least one theme (papers the model left out go to an
 * "Other related work" theme, or to the last theme when there is no room).
 * If no usable theme remains, one theme holds all papers.
 */
export const normaliseThemes = (
  themes: Array<{ name: string; description: string; paperIds: string[] }>,
  paperIds: string[],
  maxThemes: number
): IReviewTheme[] => {
  const known = new Set(paperIds);
  const out: IReviewTheme[] = [];
  for (const theme of themes) {
    const ids = [...new Set(theme.paperIds.map((id) => id.trim().toUpperCase()))].filter((id) => known.has(id));
    if (ids.length > 0 && out.length < maxThemes) out.push({ name: theme.name, description: theme.description, paperIds: ids });
  }
  if (out.length === 0) return [{ name: SINGLE_THEME_NAME, description: "", paperIds: [...paperIds] }];

  const covered = new Set(out.flatMap((theme) => theme.paperIds));
  const missing = paperIds.filter((id) => !covered.has(id));
  if (missing.length > 0) {
    if (out.length < maxThemes) {
      out.push({ name: OTHER_THEME_NAME, description: "Papers that did not fit the themes above.", paperIds: missing });
    } else {
      out[out.length - 1].paperIds.push(...missing);
    }
  }
  return out;
};

export const reviewTitle = (focus: string | null) => (focus ? `Literature Review: ${focus}` : "Literature Review");

export const runReview = async (input: ReviewInput): Promise<ReviewResult> => {
  const started = Date.now();
  const runTimeoutMs = reviewLimits.runTimeoutMs();
  const timeoutSignal = AbortSignal.timeout(runTimeoutMs);
  const signal = AbortSignal.any([input.signal, timeoutSignal]);
  const fullReadUntil = started + (runTimeoutMs * reviewLimits.fullReadSharePercent()) / 100;
  const nonce = crypto.randomBytes(8).toString("hex");
  const title = reviewTitle(input.focus);

  const read: ReviewPaper[] = [];
  const cached = new Set<string>();
  const readBy = new Map<string, ReadBy>();
  // The backup provider only when the user allowed it for this review.
  let currentPaperId: string | null = null;
  const route = createProviderRoute({
    allowBackup: input.allowBackupProvider === true,
    onSwitch: (to, reason) =>
      input.emit("provider_switch", {
        provider: to,
        label: to === "backup" ? (route.backup?.label ?? null) : null,
        reason,
        ...(currentPaperId ? { paperId: currentPaperId } : {}),
      }),
  });
  const skippedPapers: ISkippedPaper[] = [];
  let themes: IReviewTheme[] = [];
  let llmCalls = 0;
  let droppedQuotes = 0;

  const result = (status: ReviewResult["status"], errorCode: ReviewErrorCode | null, markdown = "", report?: ICitationReport): ReviewResult => ({
    status,
    errorCode,
    title,
    papers: read.map((paper) => ({
      paperId: paper.paperId,
      documentId: paper.documentId,
      fileTitle: paper.fileTitle,
      label: paper.label,
      coverage: paper.coverage,
      cached: cached.has(paper.paperId),
      readBy: readBy.get(paper.paperId) ?? "primary",
      card: paper.card as unknown as Record<string, unknown>,
    })),
    skippedPapers,
    themes,
    markdown,
    citationReport: report ?? { removed: [], sectionsWithoutCitations: [], droppedQuotes },
    llmCalls,
    aiModel: XAI_MODEL,
    allowBackupProvider: input.allowBackupProvider === true,
    ...backupUse(),
  });
  // A stored card made by the backup counts too (it was read by the backup earlier).
  const backupUse = () => {
    const used = route.answered.backup > 0 || read.some((paper) => (readBy.get(paper.paperId) ?? "primary") !== "primary");
    const config = route.backup ?? backupLlm();
    return {
      backupModel: used ? (config?.model ?? null) : null,
      backupLabel: used ? (config?.label ?? null) : null,
      backupCalls: route.answered.backup,
    };
  };
  const fail = (code: ReviewErrorCode, extra: Record<string, unknown> = {}): ReviewResult => {
    if (input.signal.aborted) return result("aborted", null);
    input.emit("error", { code, message: REVIEW_ERROR_MESSAGES[code], ...extra });
    return result("failed", code);
  };

  const entries = input.documentIds.map((documentId, index) => ({ paperId: `P${index + 1}`, documentId }));
  input.emit("start", { title, papers: entries });

  try {
    // 1. Paper cards.
    for (const { paperId, documentId } of entries) {
      if (signal.aborted) throw new ReviewAbortedError();
      currentPaperId = paperId;
      input.emit("paper_start", { paperId });
      try {
        const card = await buildPaperCard({
          workspaceId: input.workspaceId,
          paperId,
          documentId,
          nonce,
          signal,
          allowFullRead: Date.now() < fullReadUntil,
          onPart: (part, parts) => input.emit("paper_progress", { paperId, part, parts, fallback: false }),
          onFallback: () => input.emit("paper_progress", { paperId, part: 1, parts: 1, fallback: true }),
          onWait: (seconds) => input.emit("rate_limited", { seconds, paperId }),
          route,
        });
        readBy.set(paperId, card.readBy);
        llmCalls += card.llmCalls;
        droppedQuotes += card.droppedQuotes;
        if (card.cached) cached.add(paperId);
        read.push({ paperId, documentId: card.documentId, fileTitle: card.fileTitle, card: card.card, coverage: card.coverage, label: "" });
        input.emit("paper_done", {
          paperId,
          ok: true,
          title: card.card.title || card.fileTitle,
          authors: card.card.authors.slice(0, 5),
          year: yearOf(card.card),
          coverage: card.coverage,
          cached: card.cached,
          readBy: card.readBy,
        });
      } catch (error) {
        if (!(error instanceof PaperSkippedError) || signal.aborted) throw error;
        skippedPapers.push({ documentId, title: "", reason: error.reason, message: error.message });
        input.emit("paper_done", { paperId, ok: false, reason: error.reason, message: error.message });
      }
    }
    currentPaperId = null;
    if (read.length < 2) return fail("REVIEW_NOT_ENOUGH_PAPERS");

    const labels = assignLabels(read);
    read.forEach((paper, index) => (paper.label = labels[index]));
    const labelMap = new Map(read.map((paper) => [paper.paperId, paper.label]));
    const cardsOf = (ids: string[], budgetChars: number) =>
      cardsForPrompt(
        read.filter((paper) => ids.includes(paper.paperId)).map((paper) => ({ paperId: paper.paperId, card: paper.card as PaperCard })),
        budgetChars
      );
    const onWait = (seconds: number) => input.emit("rate_limited", { seconds });

    // 2. Themes.
    input.emit("stage", { stage: "themes" });
    llmCalls++;
    const proposed = await completeJson(themesSchema, {
      system: buildThemesPrompt(nonce, reviewLimits.maxThemes(), input.focus),
      user: `${dataBlock(nonce, "paper cards", cardsOf(read.map((paper) => paper.paperId), BRIEF_CARDS_CHARS))}\n\nGroup these papers into themes.`,
      maxTokens: reviewLimits.jsonMaxTokens(),
      signal,
      operation: "review themes",
      onWait,
      route,
    });
    themes = normaliseThemes(proposed.themes, read.map((paper) => paper.paperId), reviewLimits.maxThemes());
    input.emit("themes", {
      themes: themes.map((theme, index) => ({ key: `t${index + 1}`, ...theme })),
      labels: Object.fromEntries(labelMap),
    });

    // 3. One section per theme, streamed.
    const sections: Array<ReviewSection & { paperIds: string[] }> = [];
    for (const [index, theme] of themes.entries()) {
      const key = `t${index + 1}`;
      input.emit("section_start", { key, title: theme.name });
      llmCalls++;
      const body = await streamMarkdown({
        system: buildSectionPrompt(nonce, input.focus),
        user: [
          dataBlock(nonce, "theme", { name: theme.name, description: theme.description }),
          dataBlock(nonce, "paper cards", cardsOf(theme.paperIds, SECTION_CARDS_CHARS)),
          "Write the section for this theme.",
        ].join("\n\n"),
        maxTokens: reviewLimits.sectionMaxTokens(),
        signal,
        operation: "review section",
        onToken: (text) => input.emit("token", { key, text }),
        onWait,
        route,
      });
      sections.push({ key, title: theme.name, body, paperIds: theme.paperIds });
      input.emit("section_done", { key });
    }

    // 4. Introduction, research gaps, conclusion.
    input.emit("stage", { stage: "frame" });
    llmCalls++;
    const frame = await completeJson(frameSchema, {
      system: buildFramePrompt(nonce, input.focus),
      user: [
        dataBlock(nonce, "paper cards", cardsOf(read.map((paper) => paper.paperId), BRIEF_CARDS_CHARS)),
        dataBlock(nonce, "theme sections", sectionExcerpts(sections, FRAME_SECTIONS_CHARS)),
        "Write the introduction, research gaps and conclusion.",
      ].join("\n\n"),
      maxTokens: reviewLimits.jsonMaxTokens(),
      signal,
      operation: "review frame",
      onWait,
      route,
    });

    // 5. Server side: citations, table, references, Markdown.
    const removed = new Set<string>();
    const sectionsWithoutCitations: string[] = [];
    const cite = (text: string) => {
      const out = applyCitations(text, labelMap);
      out.removed.forEach((id) => removed.add(id));
      return out;
    };
    const finalSections = sections.map((section) => {
      const out = cite(section.body);
      if (!out.cited.some((id) => section.paperIds.includes(id))) sectionsWithoutCitations.push(section.title);
      return { key: section.key, title: section.title, body: out.text };
    });
    const citationReport: ICitationReport = {
      removed: [],
      sectionsWithoutCitations,
      droppedQuotes,
    };
    const markdown = assembleReview({
      title: escapeInline(title),
      introduction: cite(frame.introduction).text,
      sections: finalSections,
      table: buildComparisonTable(read),
      researchGaps: cite(frame.researchGaps).text,
      conclusion: cite(frame.conclusion).text,
      references: buildReferences(read),
    });
    citationReport.removed = [...removed].sort();
    if (citationReport.removed.length > 0) {
      console.warn(`[ai-service] Review cited ${citationReport.removed.length} unknown paper id(s); removed: ${citationReport.removed.join(", ")}`);
    }
    return result("completed", null, markdown, citationReport);
  } catch (error) {
    if (input.signal.aborted) return result("aborted", null);
    if (timeoutSignal.aborted) return fail("REVIEW_TIMEOUT");
    if (isLlmUnavailableError(error)) return fail("LLM_UNAVAILABLE");
    if (error instanceof ProviderQuotaError) {
      // Our own number (not provider text): when to try again, for the client.
      const retryAfterSeconds = error.retryAfterMs === null ? null : Math.ceil(error.retryAfterMs / 1000);
      return fail("LLM_QUOTA_EXCEEDED", { retryAfterSeconds });
    }
    console.error("[ai-service] Literature review failed:", describeErrorForLog(error));
    return fail("REVIEW_FAILED");
  } finally {
    const seconds = Math.round((Date.now() - started) / 1000);
    console.log(`[ai-service] Review run: ${read.length} paper(s) read, ${skippedPapers.length} skipped, ${llmCalls} LLM call(s), ${seconds} s`);
  }
};
