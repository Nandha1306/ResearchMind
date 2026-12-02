import { z } from "zod";
import {
  NOTE_TYPES,
  NOTE_TYPE_LABELS,
  noteContentSchema,
  noteTitleSchema,
} from "../../../../../packages/validation/schemas/note.schema";
import type { AgentWriteTool } from "./types";

const PREVIEW_CHARS = 300;

const schema = z.object({
  title: noteTitleSchema.describe("Title of the note"),
  content: noteContentSchema.describe("Full content in GitHub Flavored Markdown (up to 50,000 characters)"),
  note_type: z
    .enum(NOTE_TYPES)
    .optional()
    .describe("Kind of note: note (default), meeting_summary, literature_review or report_section"),
});

type Args = z.infer<typeof schema>;

/**
 * Proposes a Markdown note (Phase 5, PR 2). Nothing is saved here: the note
 * is created when the user approves (POST /api/documents/notes with the
 * user's own token) and is then indexed for search like an upload.
 */
export const createDocument: AgentWriteTool<Args> = {
  name: "create_document",
  description:
    "Propose saving a Markdown note in the workspace's documents (e.g. a summary, literature review or report section). It is NOT saved until the user approves it. Ground the content in what the tools returned; name the source documents.",
  schema,
  kind: "write",
  actionType: "create_document",
  async propose(args) {
    const noteType = args.note_type ?? "note";
    const content = args.content.trim();
    const excerpt = content.length > PREVIEW_CHARS ? `${content.slice(0, PREVIEW_CHARS)}…` : content;
    return {
      args: { title: args.title.trim(), content, noteType },
      preview: `Save ${NOTE_TYPE_LABELS[noteType].toLowerCase()} "${args.title.trim().slice(0, 120)}" (${content.length.toLocaleString("en-US")} characters): ${excerpt.replace(/\s+/g, " ")}`,
      warnings: [],
    };
  },
};
