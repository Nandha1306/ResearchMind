import { z } from "zod";
import { createDocument } from "./create-document";
import { createTask } from "./create-task";
import { getTeamMembers } from "./get-team-members";
import { listBoards } from "./list-boards";
import { listChannels } from "./list-channels";
import { listDocuments } from "./list-documents";
import { listTasks } from "./list-tasks";
import { postChannelMessage } from "./post-channel-message";
import { readDocument } from "./read-document";
import { searchKnowledgeBase } from "./search-knowledge-base";
import type { AgentTool } from "./types";

/**
 * The agent's tools (Phase 5; the chat tools since Phase 7). Only tools listed here exist: a tool name the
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
  listChannels,
  createTask,
  createDocument,
  postChannelMessage,
];

export const findTool = (name: string): AgentTool | undefined => AGENT_TOOLS.find((tool) => tool.name === name);

/**
 * Optional arguments also accept `null`. Models often send `"status": null`
 * for "no filter"; providers that validate tool calls against the schema
 * (Groq) rejected the whole call with 400 `tool_use_failed`, and the run
 * failed. The agent then drops null arguments (dropNullArguments) before the
 * tool's own zod schema checks them. Pure; exported for tests.
 */
export const allowNullForOptional = (schema: Record<string, unknown>): Record<string, unknown> => {
  const properties = schema.properties as Record<string, Record<string, unknown>> | undefined;
  if (!properties) return schema;
  const required = new Set((schema.required as string[] | undefined) ?? []);
  const out: Record<string, unknown> = {};
  for (const [key, property] of Object.entries(properties)) {
    if (required.has(key)) {
      out[key] = property;
      continue;
    }
    const { description, ...rest } = property;
    out[key] = { ...(description !== undefined ? { description } : {}), anyOf: [rest, { type: "null" }] };
  }
  return { ...schema, properties: out };
};

/** Top-level `null` arguments mean "not given". Pure; exported for tests. */
export const dropNullArguments = (args: unknown): unknown => {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  return Object.fromEntries(Object.entries(args as Record<string, unknown>).filter(([, value]) => value !== null));
};

/** JSON schema of a tool's arguments, as the OpenAI-compatible API expects. */
const parametersOf = (tool: AgentTool): Record<string, unknown> => {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(tool.schema as z.ZodType) as Record<string, unknown>;
  return allowNullForOptional(schema);
};

/** The `tools` array sent with every LLM call. */
export const toolDefinitions = () =>
  AGENT_TOOLS.map((tool) => ({
    type: "function" as const,
    function: { name: tool.name, description: tool.description, parameters: parametersOf(tool) },
  }));
