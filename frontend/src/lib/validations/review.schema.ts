/*
 * Literature review request (Phase 6). Mirrors the server's
 * generateReviewSchema (packages/validation/schemas/ai.schema.ts) and
 * ai-service's REVIEW_MAX_PAPERS default, so the form reports a bad selection
 * before the request. Parity: tests/client-validation-parity.test.ts.
 */
export const MIN_REVIEW_PAPERS = 2;
/** ai-service's REVIEW_MAX_PAPERS default (the server answers 400 above its setting). */
export const MAX_REVIEW_PAPERS = 8;
export const MAX_REVIEW_FOCUS_LENGTH = 300;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** The problem with the selected papers, or null when they can be reviewed. */
export const reviewSelectionProblem = (documentIds: string[]): string | null => {
  if (documentIds.length < MIN_REVIEW_PAPERS) return `Select at least ${MIN_REVIEW_PAPERS} papers`;
  if (documentIds.length > MAX_REVIEW_PAPERS) return `Select at most ${MAX_REVIEW_PAPERS} papers`;
  if (new Set(documentIds.map((id) => id.toLowerCase())).size !== documentIds.length) {
    return "Each paper can be selected only once";
  }
  return null;
};

/** The problem with the optional focus, or null. The server trims it. */
export const reviewFocusProblem = (focus: string): string | null => {
  const trimmed = focus.trim();
  if (trimmed.length > MAX_REVIEW_FOCUS_LENGTH) return `Focus cannot exceed ${MAX_REVIEW_FOCUS_LENGTH} characters`;
  if (CONTROL_CHARACTERS.test(trimmed)) return "Focus cannot contain control characters";
  return null;
};
