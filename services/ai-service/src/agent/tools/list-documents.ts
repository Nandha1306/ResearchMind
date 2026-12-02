import { z } from "zod";
import { AGENT_LIST_LIMIT } from "../agent.config";
import { getAsUser } from "../service-clients";
import type { AgentTool } from "./types";

const schema = z.object({
  file_type: z.enum(["all", "pdf", "docx"]).optional().describe("Filter by file type (default all)"),
});

type Args = z.infer<typeof schema>;
type Doc = { documentId: string; title: string; fileType: string; status: string; uploadedAt: string };
type Result = { documents: Doc[]; total: number; truncated: boolean };

/** The workspace's documents (newest first), as the user sees them. */
export const listDocuments: AgentTool<Args, Result> = {
  name: "list_documents",
  description:
    "List the documents in the workspace with id, title, file type and indexing status. Use it to find a document id before read_document.",
  schema,
  kind: "read",
  async execute(args, ctx) {
    const body = await getAsUser(
      "document",
      `/api/documents/workspace/${encodeURIComponent(ctx.workspaceId)}?limit=${AGENT_LIST_LIMIT}`,
      ctx
    );
    const rows: any[] = Array.isArray(body.data) ? body.data : [];
    const filter = args.file_type ?? "all";
    const documents = rows
      .filter((d) => filter === "all" || d.fileType === filter)
      .map((d) => ({
        documentId: String(d._id ?? d.id ?? ""),
        title: String(d.originalName ?? "Untitled document"),
        fileType: String(d.fileType ?? ""),
        status: String(d.embeddingStatus ?? ""),
        uploadedAt: String(d.createdAt ?? ""),
      }));
    return { documents, total: documents.length, truncated: Boolean(body.meta?.hasMore) };
  },
  summarize: (result) => `${result.total} document(s)${result.truncated ? " (first page)" : ""}`,
};
