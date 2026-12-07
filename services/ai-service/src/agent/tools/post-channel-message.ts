import { z } from "zod";
import {
  DM_NAME_PREFIX,
  extractMentionIds,
  MAX_CHANNEL_NAME_LENGTH,
  MAX_MENTIONS_PER_MESSAGE,
  MAX_MESSAGE_LENGTH,
} from "../../../../../packages/validation/schemas/chat.schema";
import { channelLabel, linkMentions, listAgentChannels } from "./chat-channels";
import { AgentToolError, type AgentWriteTool } from "./types";
import { fetchMembers } from "./workspace-lookups";

const PREVIEW_CHARS = 300;
/** Channel names offered to the LLM when the one it asked for does not exist. */
const SUGGESTED_CHANNELS = 30;

const schema = z.object({
  channel: z
    .string()
    .trim()
    .min(1)
    .max(MAX_CHANNEL_NAME_LENGTH + 1)
    .describe("The channel's name as list_channels shows it, e.g. general or design-team (a leading # is fine)"),
  text: z
    .string()
    .trim()
    .min(1)
    .max(MAX_MESSAGE_LENGTH)
    .describe(`The message, GitHub Flavored Markdown, up to ${MAX_MESSAGE_LENGTH} characters. Mention a team member with @ and their name as get_team_members lists it, e.g. @Meera Nair`),
});

type Args = z.infer<typeof schema>;

/**
 * Proposes a team chat message (Phase 7, PR 5). Nothing is posted here: on
 * approval the message is posted as the user (their own token), so
 * chat-service applies its usual rules; it is shown "via AI Agent".
 *
 * Only public channels and private groups the user is in; never direct
 * messages. "@Name" becomes a real mention when it names exactly one team
 * member (and, in a private group, one of its members).
 */
export const postChannelMessage: AgentWriteTool<Args> = {
  name: "post_channel_message",
  description:
    "Propose posting a message in a team chat channel or private group (as the user). It is NOT posted until the user approves it. Direct messages to one person are not possible. Use list_channels for the channel names.",
  schema,
  kind: "write",
  actionType: "post_channel_message",
  async propose(args, ctx) {
    const wanted = args.channel.replace(/^#/, "").trim().toLowerCase();
    if (wanted.startsWith(DM_NAME_PREFIX)) {
      throw new AgentToolError("Direct messages cannot be posted by the agent. Pick a channel or private group.");
    }

    const channels = await listAgentChannels(ctx);
    const channel = channels.find((c) => c.name === wanted);
    if (!channel) {
      const open = channels.filter((c) => !c.archived).map((c) => c.name);
      throw new AgentToolError(
        `No channel named "${wanted.slice(0, MAX_CHANNEL_NAME_LENGTH)}". Channels the user can post in: ${
          open.slice(0, SUGGESTED_CHANNELS).join(", ") || "none"
        }.`
      );
    }
    if (channel.archived) {
      throw new AgentToolError(`${channelLabel(channel)} is archived; nothing can be posted there.`);
    }

    const text = args.text.trim();
    let body = text;
    let warnings: string[] = [];
    if (text.includes("@")) {
      ({ body, warnings } = linkMentions(text, await fetchMembers(ctx), channel.memberIds));
    }
    if (body.length > MAX_MESSAGE_LENGTH) {
      throw new AgentToolError(`The message is too long once mentions are added; keep it under ${MAX_MESSAGE_LENGTH} characters.`);
    }
    if (extractMentionIds(body).length > MAX_MENTIONS_PER_MESSAGE) {
      throw new AgentToolError(`A message can mention at most ${MAX_MENTIONS_PER_MESSAGE} people.`);
    }

    const excerpt = text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
    return {
      args: { channelId: channel.channelId, channelName: channel.name, channelType: channel.type, body },
      preview: `Post in ${channelLabel(channel)}: ${excerpt.replace(/\s+/g, " ")}`,
      warnings,
    };
  },
};
