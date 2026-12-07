import { z } from "zod";
import { AGENT_LIST_LIMIT } from "../agent.config";
import { listAgentChannels } from "./chat-channels";
import type { AgentReadTool } from "./types";

const schema = z.object({});

type Args = z.infer<typeof schema>;
type Row = { name: string; type: "public" | "private"; description: string; archived: boolean };
type Result = { channels: Row[]; total: number };

/**
 * The team chat channels the user can post in (Phase 7, PR 5): public
 * channels and the private groups they are in. Names and descriptions only;
 * messages are never read, and direct messages are not listed.
 */
export const listChannels: AgentReadTool<Args, Result> = {
  name: "list_channels",
  description:
    "List the workspace's team chat channels the user can post in (public channels and the user's private groups): name, type, description, archived. Use it before post_channel_message when unsure of a channel's name.",
  schema,
  kind: "read",
  async execute(_args, ctx) {
    const channels = await listAgentChannels(ctx);
    return {
      channels: channels.slice(0, AGENT_LIST_LIMIT).map((c) => ({
        name: c.name,
        type: c.type,
        description: c.description,
        archived: c.archived,
      })),
      total: channels.length,
    };
  },
  summarize: (result) => `${result.total} channel(s)`,
};
