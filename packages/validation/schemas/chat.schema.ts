import { z } from "zod";

/*
 * Phase 7 chat. The limits are shared with the Channel and Message models
 * (services/chat-service/src/models) and the frontend, so they live here.
 */
export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_CHANNEL_NAME_LENGTH = 80;
export const MAX_CHANNEL_DESCRIPTION_LENGTH = 500;
/** Every channel counts, archived ones too (their names stay reserved). */
export const MAX_CHANNELS_PER_WORKSPACE = 50;
/** Distinct emojis on one message. */
export const MAX_REACTIONS_PER_MESSAGE = 20;
export const MAX_REACTION_LENGTH = 32;
export const MESSAGE_PAGE_DEFAULT = 50;
export const MESSAGE_PAGE_MAX = 100;
export const DEFAULT_CHANNEL_NAME = "general";
/** People in one private group (its creator included). */
export const MAX_GROUP_MEMBERS = 100;
/** People added in one request. */
export const MAX_MEMBERS_PER_REQUEST = 50;
/** Different people mentioned in one message (no mass pinging). */
export const MAX_MENTIONS_PER_MESSAGE = 20;

/**
 * public: every workspace member sees it. private: a group of picked members.
 * dm: a conversation between exactly two members. Private groups and direct
 * messages are visible to their members only (the workspace owner included).
 */
export const CHANNEL_TYPES = ["public", "private", "dm"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

/** Direct messages are stored under the name `dm-<id>-<id>`; nobody else may use the prefix. */
export const DM_NAME_PREFIX = "dm-";

/** Lowercase words joined by single hyphens: "research-papers", "week-3". */
export const CHANNEL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A browser-generated id that makes a retried send safe (no double post). */
export const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_:-]{8,64}$/;
/** The AI agent's sends (after the user approved them) use this prefix; the message is shown "via AI Agent". */
export const AGENT_CLIENT_MESSAGE_PREFIX = "agent:";

/**
 * A mention inside a message body is stored as `<@userId>`: ids, not names,
 * because names are not unique and can change. The browser shows "@Name".
 */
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

/**
 * One emoji: pictographs plus their joiners, variation selectors, skin tones,
 * keycaps and flags. Letters, digits on their own, text and markup are refused.
 */
export const EMOJI_PATTERN = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|⃣)+$/u;
const HAS_PICTOGRAPH = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

export const isValidEmoji = (value: string): boolean =>
  value.length > 0 && value.length <= MAX_REACTION_LENGTH && EMOJI_PATTERN.test(value) && HAS_PICTOGRAPH.test(value);

const channelNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, "Channel name is required")
  .max(MAX_CHANNEL_NAME_LENGTH, `Channel name cannot exceed ${MAX_CHANNEL_NAME_LENGTH} characters`)
  .regex(CHANNEL_NAME_PATTERN, "Channel name may only contain lowercase letters, digits and single hyphens")
  .refine((name) => !name.startsWith(DM_NAME_PREFIX), `Channel names cannot start with "${DM_NAME_PREFIX}"`);

const userIdSchema = z.string().regex(/^[a-f0-9]{24}$/i, "Invalid user id");

const userIdListSchema = z
  .array(userIdSchema)
  .max(MAX_MEMBERS_PER_REQUEST, `At most ${MAX_MEMBERS_PER_REQUEST} people at a time`)
  .refine((ids) => new Set(ids).size === ids.length, "The same person is listed twice");

const channelDescriptionSchema = z
  .string()
  .trim()
  .max(
    MAX_CHANNEL_DESCRIPTION_LENGTH,
    `Channel description cannot exceed ${MAX_CHANNEL_DESCRIPTION_LENGTH} characters`
  );

const messageBodySchema = z
  .string()
  .trim()
  .min(1, "Message cannot be empty")
  .max(MAX_MESSAGE_LENGTH, `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters`)
  .refine(
    (body) => extractMentionIds(body).length <= MAX_MENTIONS_PER_MESSAGE,
    `A message can mention at most ${MAX_MENTIONS_PER_MESSAGE} people`
  );

export const createChannelSchema = z
  .object({
    name: channelNameSchema,
    description: channelDescriptionSchema.optional(),
    /** Direct messages are opened with POST .../dms, not created here. */
    type: z.enum(["public", "private"]).optional(),
    /** Private groups only: the people to add besides the creator. */
    memberIds: userIdListSchema.optional(),
  })
  .refine((value) => value.type === "private" || value.memberIds === undefined, {
    message: "memberIds can only be given for a private channel",
    path: ["memberIds"],
  });

export const addMembersSchema = z.object({
  userIds: userIdListSchema.min(1, "Pick at least one person"),
});

export const openDirectMessageSchema = z.object({
  userId: userIdSchema,
});

export const updateChannelSchema = z
  .object({
    name: channelNameSchema.optional(),
    description: channelDescriptionSchema.optional(),
    archived: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: "Nothing to update",
  });

export const sendMessageSchema = z.object({
  body: messageBodySchema,
  clientMessageId: z
    .string()
    .regex(CLIENT_MESSAGE_ID_PATTERN, "clientMessageId must be 8-64 letters, digits, '_', ':' or '-'"),
});

export const editMessageSchema = z.object({
  body: messageBodySchema,
});

export const reactionSchema = z.object({
  emoji: z.string().refine(isValidEmoji, "emoji must be a single emoji"),
});

export type CreateChannelInput = z.infer<typeof createChannelSchema>;
export type AddMembersInput = z.infer<typeof addMembersSchema>;
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;
export type SendMessageInput = z.infer<typeof sendMessageSchema>;
