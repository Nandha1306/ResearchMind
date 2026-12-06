import type {
  CitationReport,
  ReviewCoverage,
  ReviewReadBy,
  ReviewRecord,
  ReviewStatus,
  ReviewStreamEvent,
  ReviewTheme,
  SkippedPaper,
} from "../types/review.types";
import type { DocumentItem } from "../types/document.types";
import { MAX_NOTE_CONTENT_LENGTH, MAX_NOTE_TITLE_LENGTH } from "../lib/validations/note.schema";
import { readSseStream, TypedSseParser, type SseStreamOutcome } from "./sse-reader";

/*
 * Literature review stream (Phase 6, PR 2): parsing POST /api/ai/generate-review's
 * Server-Sent Events, and the pure state the Literature Review page renders
 * from them. No React here, so the logic is unit-tested directly
 * (tests/client-review-stream.test.ts).
 *
 * Protocol (docs/reference/api.md §5c): start, then per paper paper_start /
 * paper_progress / paper_done, stage "themes", themes, per theme
 * section_start / token / section_done, stage "frame", then done (error before
 * it on failure). A stream that closes without `done` is incomplete.
 */

export const REVIEW_INCOMPLETE_MESSAGE =
  "The connection was lost before the review was finished, so it was not saved. Please try again.";
export const REVIEW_STOPPED_MESSAGE = "You stopped the review. Nothing was saved.";

const asString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const asNumber = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const asCoverage = (value: unknown): ReviewCoverage =>
  value === "capped" || value === "partial" ? value : "full";

const asCitationReport = (value: unknown): CitationReport => {
  const r = asRecord(value);
  return {
    removed: asStrings(r.removed),
    sectionsWithoutCitations: asStrings(r.sectionsWithoutCitations),
    droppedQuotes: asNumber(r.droppedQuotes),
  };
};

const asSkippedPapers = (value: unknown): SkippedPaper[] =>
  (Array.isArray(value) ? value : []).map((raw) => {
    const s = asRecord(raw);
    return {
      documentId: asString(s.documentId),
      title: asString(s.title),
      reason: asString(s.reason, "unavailable"),
      message: asString(s.message),
    };
  });

/** Turn one event name and its JSON payload into a typed event (null: unknown or malformed). */
export const toReviewEvent = (name: string, data: unknown): ReviewStreamEvent | null => {
  const d = asRecord(data);
  switch (name) {
    case "start":
      return {
        type: "start",
        title: asString(d.title, "Literature Review"),
        papers: (Array.isArray(d.papers) ? d.papers : [])
          .map((raw) => {
            const p = asRecord(raw);
            return { paperId: asString(p.paperId), documentId: asString(p.documentId) };
          })
          .filter((p) => p.paperId),
      };
    case "paper_start":
      return d.paperId ? { type: "paper_start", paperId: asString(d.paperId) } : null;
    case "paper_progress":
      return d.paperId
        ? {
            type: "paper_progress",
            paperId: asString(d.paperId),
            part: asNumber(d.part, 1),
            parts: asNumber(d.parts, 1),
            fallback: d.fallback === true,
          }
        : null;
    case "paper_done":
      if (!d.paperId) return null;
      return d.ok === true
        ? {
            type: "paper_done",
            paperId: asString(d.paperId),
            ok: true,
            title: asString(d.title),
            authors: asStrings(d.authors),
            year: typeof d.year === "string" && d.year ? d.year : null,
            coverage: asCoverage(d.coverage),
            cached: d.cached === true,
            readBy: d.readBy === "backup" || d.readBy === "both" ? d.readBy : "primary",
          }
        : {
            type: "paper_done",
            paperId: asString(d.paperId),
            ok: false,
            reason: asString(d.reason, "unavailable"),
            message: asString(d.message, "This paper could not be read."),
          };
    case "stage":
      return d.stage === "themes" || d.stage === "frame" ? { type: "stage", stage: d.stage } : null;
    case "provider_switch": {
      if (d.provider !== "primary" && d.provider !== "backup") return null;
      const reason = d.reason === "busy" || d.reason === "error" ? d.reason : "recovered";
      return {
        type: "provider_switch",
        provider: d.provider,
        label: asString(d.label).slice(0, 60) || null,
        reason,
        paperId: asString(d.paperId) || null,
      };
    }
    case "rate_limited": {
      const seconds = typeof d.seconds === "number" && Number.isFinite(d.seconds) && d.seconds > 0 ? Math.ceil(d.seconds) : null;
      return seconds ? { type: "rate_limited", seconds, paperId: asString(d.paperId) || null } : null;
    }
    case "themes": {
      const labels: Record<string, string> = {};
      for (const [id, label] of Object.entries(asRecord(d.labels))) {
        if (typeof label === "string") labels[id] = label;
      }
      return {
        type: "themes",
        themes: (Array.isArray(d.themes) ? d.themes : []).map((raw) => {
          const t = asRecord(raw);
          return {
            key: asString(t.key),
            name: asString(t.name),
            description: asString(t.description),
            paperIds: asStrings(t.paperIds),
          };
        }),
        labels,
      };
    }
    case "section_start":
      return d.key ? { type: "section_start", key: asString(d.key), title: asString(d.title) } : null;
    case "token":
      return d.key ? { type: "token", key: asString(d.key), text: asString(d.text) } : null;
    case "section_done":
      return d.key ? { type: "section_done", key: asString(d.key) } : null;
    case "error":
      return {
        type: "error",
        code: asString(d.code, "REVIEW_FAILED"),
        message: asString(d.message, storedReviewErrorMessage("REVIEW_FAILED")),
        retryAfterSeconds: typeof d.retryAfterSeconds === "number" && d.retryAfterSeconds > 0 ? d.retryAfterSeconds : null,
      };
    case "done": {
      const reviewId = typeof d.reviewId === "string" && d.reviewId ? d.reviewId : null;
      if (d.status === "completed" && typeof d.markdown === "string") {
        return {
          type: "done",
          reviewId,
          status: "completed",
          title: asString(d.title, "Literature Review"),
          markdown: d.markdown,
          citationReport: asCitationReport(d.citationReport),
          skippedPapers: asSkippedPapers(d.skippedPapers),
        };
      }
      return { type: "done", reviewId, status: "failed" };
    }
    default:
      return null;
  }
};

/** Incremental SSE parser for the review stream. */
export class ReviewStreamParser extends TypedSseParser<ReviewStreamEvent> {
  constructor() {
    super(toReviewEvent);
  }
}

/** Read the review stream to its end (see readSseStream). */
export const readReviewStream = (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onEvent: (event: ReviewStreamEvent) => void,
  isCurrent: () => boolean = () => true
): Promise<SseStreamOutcome | null> =>
  readSseStream(reader, { toEvent: toReviewEvent, onEvent, isFinal: (event) => event.type === "done", isCurrent });

// ---------------------------------------------------------------------------
// Citations while a section streams. The final Markdown comes from the server;
// these mirror its review-format.ts (applyCitations, escapeInline) so the live
// text already reads "[Kumar et al., 2023]". Parity: client-review-stream.test.ts.
// ---------------------------------------------------------------------------

/** Characters that would start Markdown structure (same as the server's escapeInline). */
export const escapeInline = (value: string) => value.replace(/\\/g, "\\\\").replace(/([*_`[\]<>|])/g, "\\$1");

const CITATION = /\s?\[\s*(P\d{1,3}(?:\s*[,;]\s*P\d{1,3})*)\s*\]/gi;

/** `[P1, P3]` -> `[Kumar et al., 2023; Lee, 2021]`; unknown ids are dropped, a bracket with none is removed. */
export const applyCitationLabels = (text: string, labels: Record<string, string>): string =>
  text.replace(CITATION, (match, group: string) => {
    const ids = group.split(/[,;]/).map((id) => id.trim().toUpperCase());
    const known = [...new Set(ids)].filter((id) => Object.prototype.hasOwnProperty.call(labels, id));
    if (known.length === 0) return "";
    const leading = match.startsWith(" ") || match.startsWith("\t") || match.startsWith("\n") ? match[0] : "";
    return `${leading}[${known.map((id) => escapeInline(labels[id] ?? id)).join("; ")}]`;
  });

/** A citation the model has started but not closed yet, at the very end of the text. */
const PARTIAL_CITATION_AT_END = /\s?\[\s*(?:P\d{0,3}(?:\s*[,;]\s*(?:P\d{0,3})?)*)?\s*$/i;

/** The text of a section that is still streaming, with labels and without a half-written citation. */
export const liveSectionText = (text: string, labels: Record<string, string>): string =>
  applyCitationLabels(text.replace(PARTIAL_CITATION_AT_END, ""), labels);

// ---------------------------------------------------------------------------
// The review the page shows: a live run, or one opened from the history.
// ---------------------------------------------------------------------------

export type ReviewPaperStatus = "waiting" | "reading" | "done" | "skipped";

export interface ReviewPaperView {
  paperId: string;
  documentId: string;
  /** The file name, from the user's selection or the stored review. */
  name: string;
  status: ReviewPaperStatus;
  part: number | null;
  parts: number | null;
  fallback: boolean;
  title: string;
  authors: string[];
  year: string | null;
  coverage: ReviewCoverage | null;
  cached: boolean;
  /** Which provider read it (null until it is read). */
  readBy: ReviewReadBy | null;
  label: string | null;
  skipMessage: string | null;
}

export interface ReviewSectionView {
  key: string;
  title: string;
  /** Raw text as streamed (with [P#] markers). */
  text: string;
  done: boolean;
}

export type ReviewStage = "reading" | "themes" | "sections" | "frame";

export interface ReviewView {
  title: string;
  focus: string;
  papers: ReviewPaperView[];
  stage: ReviewStage | null;
  /** The provider writing now; "backup" while the main one is busy. */
  provider: "primary" | "backup";
  /** The backup's name ("Google Gemini") once it was used. */
  backupLabel: string | null;
  /** Waiting for the AI provider's per-minute limit (cleared by the next event). */
  waiting: { seconds: number; paperId: string | null } | null;
  themes: ReviewTheme[];
  labels: Record<string, string>;
  sections: ReviewSectionView[];
  /** The finished review (server-built Markdown); empty until `done`. */
  markdown: string;
  citationReport: CitationReport | null;
  skippedPapers: SkippedPaper[];
  error: { code: string; message: string } | null;
  reviewId: string | null;
  status: ReviewStatus | null;
  /** `done` was received (live) or the review came from the history. */
  finished: boolean;
  /** Stored reviews only. */
  createdAt: string | null;
}

const waitingPaper = (paperId: string, documentId: string, name: string): ReviewPaperView => ({
  paperId,
  documentId,
  name,
  status: "waiting",
  part: null,
  parts: null,
  fallback: false,
  title: "",
  authors: [],
  year: null,
  coverage: null,
  cached: false,
  readBy: null,
  label: null,
  skipMessage: null,
});

/** The view before the first event: the selected papers, in order, as P1, P2, … */
export const emptyReviewView = (
  selection: Array<{ documentId: string; name: string }> = [],
  focus = ""
): ReviewView => ({
  title: focus.trim() ? `Literature Review: ${focus.trim()}` : "Literature Review",
  focus: focus.trim(),
  papers: selection.map((paper, index) => waitingPaper(`P${index + 1}`, paper.documentId, paper.name)),
  stage: null,
  provider: "primary",
  backupLabel: null,
  waiting: null,
  themes: [],
  labels: {},
  sections: [],
  markdown: "",
  citationReport: null,
  skippedPapers: [],
  error: null,
  reviewId: null,
  status: null,
  finished: false,
  createdAt: null,
});

const updatePaper = (view: ReviewView, paperId: string, change: (paper: ReviewPaperView) => ReviewPaperView): ReviewView => ({
  ...view,
  papers: view.papers.map((paper) => (paper.paperId === paperId ? change(paper) : paper)),
});

const nameOf = (view: ReviewView, documentId: string) =>
  view.papers.find((paper) => paper.documentId === documentId)?.name ?? "";

/** " Try again in about N minutes." for a known wait (empty otherwise). */
export const tryAgainIn = (seconds: number | null | undefined): string => {
  if (!seconds || seconds <= 0) return "";
  const minutes = Math.ceil(seconds / 60);
  return ` Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
};

/** Apply one stream event. Pure: returns a new view. Events after `done` are ignored. */
export const applyReviewEvent = (view: ReviewView, event: ReviewStreamEvent): ReviewView => {
  if (view.finished) return view;
  if (event.type === "rate_limited") return { ...view, waiting: { seconds: event.seconds, paperId: event.paperId } };
  // Any other event means the wait is over.
  return applyProgressEvent(view.waiting ? { ...view, waiting: null } : view, event);
};

const applyProgressEvent = (view: ReviewView, event: Exclude<ReviewStreamEvent, { type: "rate_limited" }>): ReviewView => {
  switch (event.type) {
    case "start":
      return {
        ...view,
        title: event.title,
        papers: event.papers.map((p) => waitingPaper(p.paperId, p.documentId, nameOf(view, p.documentId))),
      };
    case "paper_start":
      return { ...updatePaper(view, event.paperId, (paper) => ({ ...paper, status: "reading" })), stage: "reading" };
    case "paper_progress":
      return updatePaper(view, event.paperId, (paper) => ({
        ...paper,
        status: "reading",
        part: event.part,
        parts: event.parts,
        fallback: paper.fallback || event.fallback,
      }));
    case "paper_done":
      return updatePaper(view, event.paperId, (paper) =>
        event.ok
          ? {
              ...paper,
              status: "done",
              title: event.title,
              authors: event.authors,
              year: event.year,
              coverage: event.coverage,
              cached: event.cached,
              readBy: event.readBy,
            }
          : { ...paper, status: "skipped", skipMessage: event.message }
      );
    case "stage":
      return { ...view, stage: event.stage };
    case "provider_switch":
      return { ...view, provider: event.provider, backupLabel: event.label ?? view.backupLabel };
    case "themes":
      return {
        ...view,
        themes: event.themes,
        labels: event.labels,
        papers: view.papers.map((paper) => ({ ...paper, label: event.labels[paper.paperId] ?? paper.label })),
      };
    case "section_start":
      return {
        ...view,
        stage: "sections",
        sections: [...view.sections.filter((s) => s.key !== event.key), { key: event.key, title: event.title, text: "", done: false }],
      };
    case "token":
      return {
        ...view,
        sections: view.sections.map((s) => (s.key === event.key ? { ...s, text: s.text + event.text } : s)),
      };
    case "section_done":
      return { ...view, sections: view.sections.map((s) => (s.key === event.key ? { ...s, done: true } : s)) };
    case "error":
      return { ...view, error: { code: event.code, message: event.message + tryAgainIn(event.retryAfterSeconds) } };
    case "done":
      if (event.status === "completed") {
        return {
          ...view,
          title: event.title,
          markdown: event.markdown,
          citationReport: event.citationReport,
          skippedPapers: event.skippedPapers.map((s) => ({ ...s, title: s.title || nameOf(view, s.documentId) })),
          reviewId: event.reviewId,
          status: "completed",
          finished: true,
        };
      }
      return {
        ...view,
        reviewId: event.reviewId,
        status: "failed",
        finished: true,
        error: view.error ?? { code: "REVIEW_FAILED", message: storedReviewErrorMessage("REVIEW_FAILED") },
      };
    default:
      return view;
  }
};

/**
 * A stored review as a view. `names` maps document ids to file names (the
 * workspace's documents) for skipped papers, which are stored without a title.
 */
export const viewFromReviewRecord = (record: ReviewRecord, names: Record<string, string> = {}): ReviewView => {
  const papers = record.papers ?? [];
  const skipped = record.skippedPapers ?? [];
  const order = record.documentIds?.length ? record.documentIds : [...papers.map((p) => p.documentId), ...skipped.map((s) => s.documentId)];
  const views: ReviewPaperView[] = order.map((documentId, index) => {
    const paper = papers.find((p) => p.documentId === documentId);
    if (paper) {
      return {
        ...waitingPaper(paper.paperId, documentId, paper.fileTitle || names[documentId] || ""),
        status: "done",
        title: paper.card?.title || paper.fileTitle,
        authors: paper.card?.authors ?? [],
        year: paper.card?.year || null,
        coverage: paper.coverage,
        cached: paper.cached,
        readBy: paper.readBy ?? "primary",
        label: paper.label || null,
      };
    }
    const skip = skipped.find((s) => s.documentId === documentId);
    return {
      ...waitingPaper(`P${index + 1}`, documentId, skip?.title || names[documentId] || ""),
      status: skip ? "skipped" : "waiting",
      skipMessage: skip?.message ?? null,
    };
  });
  return {
    ...emptyReviewView([], record.focus ?? ""),
    title: record.title,
    papers: views,
    backupLabel: record.backupLabel ?? null,
    themes: (record.themes ?? []).map((theme, index) => ({ key: `t${index + 1}`, ...theme })),
    labels: Object.fromEntries(papers.filter((p) => p.label).map((p) => [p.paperId, p.label])),
    markdown: record.markdown ?? "",
    citationReport: record.citationReport ?? null,
    skippedPapers: skipped.map((s) => ({ ...s, title: s.title || names[s.documentId] || "" })),
    error:
      record.status === "failed"
        ? { code: record.errorCode ?? "REVIEW_FAILED", message: storedReviewErrorMessage(record.errorCode ?? "REVIEW_FAILED") }
        : null,
    reviewId: record._id,
    status: record.status,
    finished: true,
    createdAt: record.createdAt ?? null,
  };
};

/** The fixed messages of a stored failed review (the stream sends them live). */
export const storedReviewErrorMessage = (code: string): string => {
  switch (code) {
    case "REVIEW_NOT_ENOUGH_PAPERS":
      return "At least two of the selected papers must be readable to write a review. See the papers marked as skipped, then try again.";
    case "LLM_UNAVAILABLE":
      return "AI service is temporarily unavailable. Please try again.";
    case "LLM_QUOTA_EXCEEDED":
      return "The AI provider's usage limit has been reached. Papers read in full so far were saved, so a later attempt continues from them.";
    case "REVIEW_TIMEOUT":
      return "The review took too long and was stopped. Try fewer or shorter papers.";
    default:
      return "The review stopped because of an unexpected error. Please try again.";
  }
};

// ---------------------------------------------------------------------------
// Labels and descriptions
// ---------------------------------------------------------------------------

export const COVERAGE_LABELS: Record<ReviewCoverage, string> = {
  full: "Read in full",
  capped: "Read up to the length limit",
  partial: "Beginning only (fallback)",
};

/** One line about a paper's state in the progress list. */
export const describePaper = (paper: ReviewPaperView, backupLabel: string | null = null): string => {
  const state = paperState(paper);
  if (paper.status !== "done" || !paper.readBy || paper.readBy === "primary") return state;
  const name = backupLabel || "the backup AI provider";
  return `${state} · ${paper.readBy === "both" ? "partly read" : "read"} by ${name}`;
};

const paperState = (paper: ReviewPaperView): string => {
  switch (paper.status) {
    case "waiting":
      return "Waiting";
    case "reading":
      if (paper.fallback) return "Reading the beginning (fallback)";
      if (paper.parts && paper.parts > 1 && paper.part) return `Reading part ${paper.part} of ${paper.parts}`;
      return "Reading";
    case "done":
      if (paper.cached) return "Ready (reused from an earlier review)";
      return paper.coverage ? COVERAGE_LABELS[paper.coverage] : "Ready";
    case "skipped":
      return paper.skipMessage || "Skipped";
  }
};

/** What the review is doing now, for the status line. */
export const describeStage = (view: ReviewView): string => {
  if (view.finished) return view.status === "completed" ? "Finished" : "Stopped";
  const stage = currentStage(view);
  return view.provider === "backup" ? `${stage} · using ${view.backupLabel || "the backup AI provider"}` : stage;
};

const currentStage = (view: ReviewView): string => {
  if (view.waiting) {
    const where = view.waiting.paperId ? ` (paper ${view.waiting.paperId})` : "";
    return `Waiting about ${view.waiting.seconds} s for the AI provider's per-minute limit${where}`;
  }
  switch (view.stage) {
    case "reading": {
      const reading = view.papers.find((paper) => paper.status === "reading");
      const done = view.papers.filter((paper) => paper.status === "done" || paper.status === "skipped").length;
      return reading
        ? `Reading paper ${reading.paperId} (${done + 1} of ${view.papers.length})`
        : `Reading papers (${done} of ${view.papers.length})`;
    }
    case "themes":
      return "Grouping the papers into themes";
    case "sections": {
      const current = view.sections.find((s) => !s.done);
      return current ? `Writing: ${current.title}` : "Writing the theme sections";
    }
    case "frame":
      return "Writing the introduction, research gaps and conclusion";
    default:
      return "Starting";
  }
};

/** The Markdown to show while the review is being written (sections only, with labels). */
export const liveMarkdown = (view: ReviewView): string =>
  view.sections
    .map((section) => {
      const body = section.done ? applyCitationLabels(section.text, view.labels) : liveSectionText(section.text, view.labels);
      return `## ${escapeInline(section.title)}\n\n${body.trim() || "…"}`;
    })
    .join("\n\n");

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the server's citation checks found, as sentences for the reader (empty when nothing). */
export const citationNotes = (report: CitationReport | null): string[] => {
  if (!report) return [];
  const notes: string[] = [];
  if (report.removed.length > 0) {
    notes.push(
      `The AI cited ${plural(report.removed.length, "paper id", "paper ids")} that ${
        report.removed.length === 1 ? "is" : "are"
      } not in this review (${report.removed.join(", ")}); those citations were removed.`
    );
  }
  if (report.sectionsWithoutCitations.length > 0) {
    notes.push(`No paper is cited in: ${report.sectionsWithoutCitations.join("; ")}. Check these sections against the papers.`);
  }
  if (report.droppedQuotes > 0) {
    notes.push(
      `${plural(report.droppedQuotes, "quote was", "quotes were")} left out because ${
        report.droppedQuotes === 1 ? "it was" : "they were"
      } not found word for word in the paper's text.`
    );
  }
  return notes;
};

// ---------------------------------------------------------------------------
// Saving, exporting, picking papers
// ---------------------------------------------------------------------------

/** The note title for a review (notes allow MAX_NOTE_TITLE_LENGTH characters). */
export const reviewNoteTitle = (title: string): string => {
  const clean = title.replace(/\s+/g, " ").trim() || "Literature Review";
  return clean.length > MAX_NOTE_TITLE_LENGTH ? `${clean.slice(0, MAX_NOTE_TITLE_LENGTH - 1).trimEnd()}…` : clean;
};

/** Why the review cannot be saved as a note, or null. */
export const reviewNoteProblem = (markdown: string): string | null => {
  const trimmed = markdown.trim();
  if (!trimmed) return "There is no review text to save.";
  if (trimmed.length > MAX_NOTE_CONTENT_LENGTH) {
    return `This review is longer than a note can hold (${MAX_NOTE_CONTENT_LENGTH.toLocaleString("en-US")} characters). Download the Markdown instead.`;
  }
  return null;
};

/** A safe file name for the downloaded Markdown: "literature-review-attention-models.md". */
export const reviewFileName = (title: string): string => {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return `${slug || "literature-review"}.md`;
};

/** Documents that can be reviewed: uploaded papers (PDF, DOCX), never notes. */
export const reviewableDocuments = (documents: DocumentItem[] | undefined): DocumentItem[] =>
  (documents ?? []).filter((doc) => doc.fileType === "pdf" || doc.fileType === "docx");

/** Select or unselect a paper, keeping the selection order and at most `max` papers. */
export const toggleSelection = (selected: string[], documentId: string, max: number): string[] => {
  if (selected.includes(documentId)) return selected.filter((id) => id !== documentId);
  if (selected.length >= max) return selected;
  return [...selected, documentId];
};
