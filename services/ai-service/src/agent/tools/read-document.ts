import { z } from "zod";
import { agentLimits } from "../agent.config";
import { getDocumentText } from "../service-clients";
import { AgentToolError, type AgentReadTool } from "./types";

const schema = z.object({
  document_id: z
    .string()
    .regex(/^[a-f0-9]{24}$/i, "document_id must be a document id from list_documents or search results")
    .describe("Document id (from list_documents or search_knowledge_base)"),
});

type Args = z.infer<typeof schema>;
type Result = { documentId: string; title: string; text: string; totalChars: number; truncated: boolean };

/**
 * The extracted text of one document of this workspace, truncated
 * (AGENT_READ_DOCUMENT_CHARS). document-service refuses documents of other
 * workspaces (403) and deleted ones (410).
 */
export const readDocument: AgentReadTool<Args, Result> = {
  name: "read_document",
  description:
    "Read the extracted text of one document in the workspace (long documents are truncated). Prefer search_knowledge_base for specific facts; use this to summarise or review a whole document.",
  schema,
  kind: "read",
  async execute(args, ctx) {
    const doc = await getDocumentText(args.document_id, agentLimits.readDocumentChars(), ctx);
    if (!doc.text.trim()) {
      throw new AgentToolError("This document has no extracted text.");
    }
    return {
      documentId: doc.documentId,
      title: doc.title || "Untitled document",
      text: doc.text,
      totalChars: doc.totalChars,
      truncated: doc.truncated,
    };
  },
  summarize: (result) =>
    `Read "${result.title.slice(0, 80)}" (${result.text.length.toLocaleString("en-US")} characters${result.truncated ? ", truncated" : ""})`,
};
