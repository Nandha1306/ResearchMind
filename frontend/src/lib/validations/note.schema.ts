import { z } from "zod";

/*
 * Notes (Phase 5). Mirrors the server's createNoteSchema
 * (packages/validation/schemas/note.schema.ts), so a bad value is reported in
 * the form instead of by a late server 400 (same approach as ISS-039).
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

export const createNoteFormSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, { message: "Title is required" })
    .max(MAX_NOTE_TITLE_LENGTH, { message: `Title must be at most ${MAX_NOTE_TITLE_LENGTH} characters` })
    .refine((value) => ![...value].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127), {
      message: "Title cannot contain control characters",
    }),
  content: z
    .string()
    .trim()
    .min(1, { message: "Content is required" })
    .max(MAX_NOTE_CONTENT_LENGTH, { message: `Content must be at most ${MAX_NOTE_CONTENT_LENGTH.toLocaleString("en-US")} characters` }),
  noteType: z.enum(NOTE_TYPES),
});

export type CreateNoteForm = z.infer<typeof createNoteFormSchema>;
