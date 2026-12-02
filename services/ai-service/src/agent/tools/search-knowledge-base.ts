import { z } from "zod";
import { semanticSearch } from "../../services/query.service";
import { AgentToolError, type AgentReadTool } from "./types";

const SNIPPET_CHARS = 700;

const schema = z.object({
  query: z.string().trim().min(1).max(500).describe("Natural-language search query"),
  top_k: z.number().int().min(1).max(10).optional().describe("How many passages to return (1-10, default 5)"),
});

type Args = z.infer<typeof schema>;
type Result = { results: { documentId: string; title: string; score: number; passage: string }[] };

/**
 * Semantic search over the workspace's indexed documents. Reuses the RAG
 * retrieval: relevance cut-off, model filter, and the live-document check
 * that drops deleted or foreign documents (SEC-012).
 */
export const searchKnowledgeBase: AgentReadTool<Args, Result> = {
  name: "search_knowledge_base",
  description:
    "Semantically search the workspace's uploaded documents (papers, notes). Returns the most relevant passages with their document id and title. Use it to find information before answering.",
  schema,
  kind: "read",
  async execute(args, ctx) {
    let chunks;
    try {
      chunks = await semanticSearch({ workspaceId: ctx.workspaceId, query: args.query, topK: args.top_k ?? 5 });
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      throw new AgentToolError("Document search is unavailable right now.");
    }
    return {
      results: chunks.map((chunk) => ({
        documentId: chunk.documentId,
        title: chunk.title ?? "Untitled document",
        score: Math.round(chunk.score * 1000) / 1000,
        passage: chunk.text.slice(0, SNIPPET_CHARS),
      })),
    };
  },
  summarize: (result) =>
    result.results.length === 0
      ? "No relevant passages found"
      : `${result.results.length} passage(s) from ${new Set(result.results.map((r) => r.documentId)).size} document(s)`,
};
