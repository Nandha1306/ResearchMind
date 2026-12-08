import { mentionToken } from "../../../../../packages/validation/schemas/chat.schema";
import { getAsUser } from "../service-clients";
import type { AgentContext } from "./types";
import type { Member } from "./workspace-lookups";

/** A channel the agent may know about: public channels and the private groups the user is in. Never direct messages. */
export interface AgentChannel {
  channelId: string;
  name: string;
  type: "public" | "private";
  description: string;
  archived: boolean;
  /** Private groups only. */
  memberIds: string[] | null;
}

/**
 * The user's channels, read as the user (chat-service shows each user only
 * the private groups they are in). Direct messages are left out: the agent
 * never reads or posts in a private conversation between two people.
 */
export const listAgentChannels = async (ctx: AgentContext): Promise<AgentChannel[]> => {
  const body = await getAsUser("chat", `/api/chat/workspaces/${encodeURIComponent(ctx.workspaceId)}/channels`, ctx);
  const rows: any[] = Array.isArray(body.data) ? body.data : [];
  return rows
    .filter((c) => (c.type ?? "public") !== "dm")
    .map((c) => ({
      channelId: String(c._id ?? ""),
      name: String(c.name ?? ""),
      type: c.type === "private" ? ("private" as const) : ("public" as const),
      description: String(c.description ?? ""),
      archived: Boolean(c.archivedAt),
      memberIds: c.type === "private" && Array.isArray(c.memberIds) ? c.memberIds.map(String) : null,
    }));
};

/** "#papers" or "design-team (private group)". */
export const channelLabel = (channel: Pick<AgentChannel, "name" | "type">) =>
  channel.type === "private" ? `${channel.name} (private group)` : `#${channel.name}`;

// "@" at the start or after a non-word character (not in an e-mail address), then up to four words.
const MENTION_CANDIDATE = /(^|[^\p{L}\p{N}_])@(\p{L}[\p{L}\p{M}\p{N}'’.-]*(?: \p{L}[\p{L}\p{M}\p{N}'’.-]*){0,3})/gu;

/**
 * Turn "@Name" in the agent's text into mention tokens (`<@userId>`), so the
 * people are really mentioned. Full names are tried longest first, then a
 * first name on its own. A name that matches nobody or several people, or
 * someone outside the private group, stays plain text, with a warning for
 * the approval card. Pure; exported for tests.
 */
export const linkMentions = (
  text: string,
  members: readonly Member[],
  groupMemberIds: readonly string[] | null = null
): { body: string; warnings: string[]; mentionedIds: string[] } => {
  const byFull = new Map<string, string[]>();
  const byFirst = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, userId: string) => {
    if (!key) return;
    const ids = map.get(key) ?? [];
    if (!ids.includes(userId)) map.set(key, [...ids, userId]);
  };
  for (const m of members) {
    const name = m.name.trim().toLowerCase().replace(/\s+/g, " ");
    add(byFull, name, m.userId.toLowerCase());
    add(byFirst, name.split(" ")[0], m.userId.toLowerCase());
  }

  const warnings = new Set<string>();
  const mentioned = new Set<string>();
  const body = text.replace(MENTION_CANDIDATE, (whole, lead: string, words: string) => {
    const parts = words.split(" ");
    for (let k = parts.length; k >= 1; k -= 1) {
      const written = parts.slice(0, k).join(" ");
      const name = written.replace(/[.'’-]+$/, ""); // "@Meera." ends a sentence
      const key = name.toLowerCase();
      const ids = byFull.get(key) ?? (k === 1 ? byFirst.get(key) : undefined);
      if (!ids) continue;
      if (ids.length > 1) {
        warnings.add(`"@${name}" matches ${ids.length} team members, so nobody is mentioned.`);
        return whole;
      }
      const userId = ids[0];
      if (groupMemberIds && !groupMemberIds.includes(userId)) {
        warnings.add(`${name} is not in this private group, so they will not be notified.`);
        return whole;
      }
      mentioned.add(userId);
      const rest = words.slice(name.length);
      return `${lead}${mentionToken(userId)}${rest}`;
    }
    warnings.add(`"@${parts[0].replace(/[.'’-]+$/, "")}" is not a team member, so it stays plain text.`);
    return whole;
  });
  return { body, warnings: [...warnings], mentionedIds: [...mentioned] };
};
