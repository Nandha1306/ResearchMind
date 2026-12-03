import { z } from "zod";

/*
 * AI agent instruction (Phase 5). Mirrors the server's agentRunSchema
 * (packages/validation/schemas/ai.schema.ts): 3..2,000 characters after trim.
 * Parity: tests/client-validation-parity.test.ts.
 */
export const MIN_AGENT_INSTRUCTION_LENGTH = 3;
export const MAX_AGENT_INSTRUCTION_LENGTH = 2000;

export const agentInstructionSchema = z
  .string()
  .trim()
  .min(MIN_AGENT_INSTRUCTION_LENGTH, `Instruction must contain at least ${MIN_AGENT_INSTRUCTION_LENGTH} characters`)
  .max(MAX_AGENT_INSTRUCTION_LENGTH, `Instruction cannot exceed ${MAX_AGENT_INSTRUCTION_LENGTH} characters`);

/** The validation message for an instruction, or null when it is valid. */
export const agentInstructionError = (value: string): string | null => {
  const result = agentInstructionSchema.safeParse(value);
  return result.success ? null : (result.error.issues[0]?.message ?? "Invalid instruction");
};
