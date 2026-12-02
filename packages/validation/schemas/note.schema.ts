import { z } from "zod";

/**
 * Notes (Phase 5): Markdown documents written in the app (by a user, or by the
 * AI agent after the user approves). Stored as documents with fileType "note"
 * and indexed for search like uploads; there is no stored file.
 */
export const NOTE_TYPES = ["note", "meeting_summary", "literature_review", "report_section"] as const;
export type NoteType = (typeof NOTE_TYPES)[number];

export const NOTE_TYPE_LABELS: Record<NoteType, string> = {
  note: "Note",
  meeting_summary: "Meeting summary",
  literature_review: "Literature review",
  report_section: "Report section",
};

export const MAX_NOTE_TITLE_LENGTH = 200;
export const MAX_NOTE_CONTENT_LENGTH = 50_000;

const workspaceIdSchema = z.string().regex(/^[a-f0-9]{24}$/i, "Invalid workspace ID");

export const noteTitleSchema = z
  .string()
  .trim()
  .min(1, "Note title is required")
  .max(MAX_NOTE_TITLE_LENGTH, `Note title cannot exceed ${MAX_NOTE_TITLE_LENGTH} characters`)
  .regex(/^[^\u0000-\u001f\u007f]*$/, "Note title cannot contain control characters");

export const noteContentSchema = z
  .string()
  .trim()
  .min(1, "Note content is required")
  .max(MAX_NOTE_CONTENT_LENGTH, `Note content cannot exceed ${MAX_NOTE_CONTENT_LENGTH} characters`);

/** POST /api/documents/notes */
export const createNoteSchema = z.object({
  workspaceId: workspaceIdSchema,
  title: noteTitleSchema,
  content: noteContentSchema,
  noteType: z.enum(NOTE_TYPES).optional().default("note"),
});

export type CreateNoteInput = z.infer<typeof createNoteSchema>;
