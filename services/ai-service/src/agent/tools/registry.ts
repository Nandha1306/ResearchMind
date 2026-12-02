import { z } from "zod";
import { createDocument } from "./create-document";
import { createTask } from "./create-task";
import { getTeamMembers } from "./get-team-members";
import { listBoards } from "./list-boards";
import { listDocuments } from "./list-documents";
import { listTasks } from "./list-tasks";
import { readDocument } from "./read-document";
import { searchKnowledgeBase } from "./search-knowledge-base";
import type { AgentTool } from "./types";

/**
 * The agent's tools (Phase 5). Only tools listed here exist: a tool name the
 * LLM invents is answered with an error, never executed. Read tools run
 * during the loop; write tools only PROPOSE a change, which runs after the
 * user approves it (agent-approval.service.ts).
 */
export const AGENT_TOOLS: readonly AgentTool[] = [
  searchKnowledgeBase,
  listDocuments,
  readDocument,
  listTasks,
  listBoards,
  getTeamMembers,
  createTask,
  createDocument,
];

export const findTool = (name: string): AgentTool | undefined => AGENT_TOOLS.find((tool) => tool.name === name);

/** JSON schema of a tool's arguments, as the OpenAI-compatible API expects. */
const parametersOf = (tool: AgentTool): Record<string, unknown> => {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(tool.schema as z.ZodType) as Record<string, unknown>;
  return schema;
};

/** The `tools` array sent with every LLM call. */
export const toolDefinitions = () =>
  AGENT_TOOLS.map((tool) => ({
    type: "function" as const,
    function: { name: tool.name, description: tool.description, parameters: parametersOf(tool) },
  }));
