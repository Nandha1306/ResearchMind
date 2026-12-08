import { z } from "zod";

/*
 * Team chat (Phase 7). Mirrors packages/validation/schemas/chat.schema.ts
 * (the frontend does not import the server package). Parity:
 * tests/client-validation-parity.test.ts.
 */
export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_CHANNEL_NAME_LENGTH = 80;
export const MAX_CHANNEL_DESCRIPTION_LENGTH = 500;
export const CHANNEL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_MENTIONS_PER_MESSAGE = 20;
export const AGENT_CLIENT_MESSAGE_PREFIX = "agent:";

/** A mention in a stored body is `<@userId>`; the browser shows "@Name". */
const MENTION_TOKEN = /<@([a-fA-F0-9]{24})>/g;
export const mentionToken = (userId: string) => `<@${userId.toLowerCase()}>`;

/** The distinct user ids mentioned in a body, in order of first mention, lowercased. */
export const extractMentionIds = (body: string): string[] => {
  const ids = new Set<string>();
  for (const match of body.matchAll(MENTION_TOKEN)) ids.add(match[1].toLowerCase());
  return [...ids];
};

/** Replace each mention token (`<@id>`) with whatever `render` returns for that id. */
export const replaceMentions = (body: string, render: (userId: string) => string): string =>
  body.replace(MENTION_TOKEN, (_token, id: string) => render(id.toLowerCase()));

export const channelNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, "Channel name is required")
  .max(MAX_CHANNEL_NAME_LENGTH, `Channel name cannot exceed ${MAX_CHANNEL_NAME_LENGTH} characters`)
  .regex(CHANNEL_NAME_PATTERN, "Use lowercase letters, digits and single hyphens, e.g. research-papers");

export const channelDescriptionSchema = z
  .string()
  .trim()
  .max(MAX_CHANNEL_DESCRIPTION_LENGTH, `Description cannot exceed ${MAX_CHANNEL_DESCRIPTION_LENGTH} characters`);

export const messageBodySchema = z
  .string()
  .trim()
  .min(1, "Message cannot be empty")
  .max(MAX_MESSAGE_LENGTH, `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters`)
  .refine(
    (body) => extractMentionIds(body).length <= MAX_MENTIONS_PER_MESSAGE,
    `A message can mention at most ${MAX_MENTIONS_PER_MESSAGE} people`
  );

const firstIssue = (result: z.ZodSafeParseResult<unknown>, fallback: string): string | null =>
  result.success ? null : (result.error.issues[0]?.message ?? fallback);

/** The validation message for a channel name, or null when it is valid. */
export const channelNameError = (value: string): string | null =>
  firstIssue(channelNameSchema.safeParse(value), "Invalid channel name");

/** The validation message for a channel description, or null when it is valid. */
export const channelDescriptionError = (value: string): string | null =>
  firstIssue(channelDescriptionSchema.safeParse(value), "Invalid description");

/** The validation message for a message body, or null when it is valid. */
export const messageBodyError = (value: string): string | null =>
  firstIssue(messageBodySchema.safeParse(value), "Invalid message");

/**
 * What the user typed, as the name the server will store: lowercase, spaces
 * and underscores become hyphens ("Research Papers" → "research-papers").
 * Only a typing aid; the server's rule is still checked.
 */
export const suggestChannelName = (value: string): string =>
  value
    .toLowerCase()
    .replace(/^#/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-{2,}/g, "-");
