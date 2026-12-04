import { timeouts } from "../config/timeouts";
import { DOCUMENT_TEXT_PAGE_CHARS } from "./review.config";

/**
 * Reads a selected paper's extracted text for the literature review
 * (Phase 6), page by page from document-service's internal text route
 * (GET /internal/documents/:id/text, internal token). ai-service has checked
 * the caller's membership of the workspace before; the route refuses a
 * document of another workspace (403), a deleted one (410) or a missing one
 * (404). The text never leaves the server except inside LLM prompts.
 */

export type PaperSkipReason =
  | "not_found"
  | "deleted"
  | "forbidden"
  | "not_a_paper"
  | "empty_text"
  | "unavailable"
  | "llm_failed";

/** Fixed, user-facing reasons a paper was left out of a review. */
export const PAPER_SKIP_MESSAGES: Record<PaperSkipReason, string> = {
  not_found: "Not found (it may have been deleted).",
  deleted: "This document was deleted.",
  forbidden: "This document is not in this workspace.",
  not_a_paper: "Notes cannot be reviewed; select uploaded papers.",
  empty_text: "No text could be extracted from this document (it may be a scanned PDF).",
  unavailable: "The document service is unavailable right now.",
  llm_failed: "The AI could not read this paper.",
};

/** A paper could not be read: it is skipped and reported. */
export class PaperSkippedError extends Error {
  constructor(public readonly reason: PaperSkipReason) {
    super(PAPER_SKIP_MESSAGES[reason]);
    this.name = "PaperSkippedError";
  }
}

export interface PaperText {
  documentId: string;
  title: string;
  fileType: string;
  /** The text read: the whole extracted text, or its first `maxChars` characters. */
  text: string;
  /** Length of the whole extracted text. */
  totalChars: number;
}

const documentServiceUrl = () => (process.env.DOCUMENT_SERVICE_URL || "http://localhost:5003").replace(/\/+$/, "");

const statusReason = (status: number): PaperSkipReason =>
  status === 404 ? "not_found" : status === 410 ? "deleted" : status === 403 ? "forbidden" : "unavailable";

const readPage = async (documentId: string, workspaceId: string, offset: number, maxChars: number, signal: AbortSignal) => {
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!token) throw new PaperSkippedError("unavailable");
  const query = new URLSearchParams({ workspaceId, maxChars: String(maxChars), offset: String(offset) });
  let response: Response;
  try {
    response = await fetch(`${documentServiceUrl()}/internal/documents/${encodeURIComponent(documentId)}/text?${query}`, {
      headers: { "X-Internal-Token": token },
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeouts.documentSourceMs())]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new PaperSkippedError("unavailable");
  }
  if (!response.ok) throw new PaperSkippedError(statusReason(response.status));
  const body = await response.json().catch(() => null);
  const data = body?.data;
  if (body?.success !== true || !data || typeof data.text !== "string" || typeof data.totalChars !== "number") {
    throw new PaperSkippedError("unavailable");
  }
  return data as { documentId: string; title: string; fileType: string; text: string; totalChars: number; truncated: boolean };
};

/**
 * The text of one paper, at most `maxChars` characters (REVIEW_PAPER_MAX_CHARS
 * or REVIEW_FALLBACK_CHARS), read in pages of DOCUMENT_TEXT_PAGE_CHARS.
 * Notes (fileType "note") and documents without text are refused.
 */
export const readPaperText = async (
  documentId: string,
  workspaceId: string,
  maxChars: number,
  signal: AbortSignal
): Promise<PaperText> => {
  const first = await readPage(documentId, workspaceId, 0, Math.min(maxChars, DOCUMENT_TEXT_PAGE_CHARS), signal);
  if (first.fileType === "note") throw new PaperSkippedError("not_a_paper");

  const goal = Math.min(first.totalChars, maxChars);
  let text = first.text;
  while (text.length < goal) {
    const page = await readPage(documentId, workspaceId, text.length, Math.min(goal - text.length, DOCUMENT_TEXT_PAGE_CHARS), signal);
    if (!page.text) break; // the text changed while it was read: use what we have
    text += page.text;
  }
  if (!text.trim()) throw new PaperSkippedError("empty_text");

  return {
    documentId: String(first.documentId),
    title: String(first.title ?? "").trim() || "Untitled document",
    fileType: String(first.fileType ?? ""),
    text,
    totalChars: first.totalChars,
  };
};

/**
 * Split a paper into parts of at most `partChars` characters, preferring a
 * paragraph break, then a line break, then a sentence end in the last third
 * of each part; a hard cut only when there is none. Parts are trimmed; empty
 * parts are dropped. Pure; exported for tests.
 */
export const splitIntoParts = (text: string, partChars: number): string[] => {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > partChars) {
    const window = rest.slice(0, partChars);
    const floor = Math.floor(partChars * (2 / 3));
    const candidates = [window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(". ") + 1];
    const cut = candidates.find((index) => index >= floor) ?? partChars;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
};
