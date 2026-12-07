import { mentionToken, replaceMentions } from "../lib/validations/chat.schema";
import type { ChatChannel } from "../types/chat.types";
import type { WorkspaceMember } from "../types/workspace.types";

/*
 * @mentions (Phase 7, PR 5). A stored body holds `<@userId>`; the message
 * box shows "@Name" and remembers which name was picked for whom, so the
 * text is turned into tokens only when it is sent. Pure; tested in
 * tests/client-chat.test.ts.
 */

/** Someone who can be mentioned in the open conversation. */
export interface MentionPerson {
  userId: string;
  label: string;
}

/** Who can be mentioned: everyone who can see the conversation, except yourself. */
export const mentionPeople = (
  channel: Pick<ChatChannel, "type" | "memberIds"> | null,
  members: readonly WorkspaceMember[] | null | undefined,
  selfId: string | null,
  nameOf: (userId: string) => string
): MentionPerson[] => {
  if (!channel) return [];
  const ids =
    (channel.type ?? "public") === "public" ? (members ?? []).map((m) => m.userId) : (channel.memberIds ?? []);
  return ids
    .filter((id) => id !== selfId)
    .map((userId) => ({ userId, label: nameOf(userId) }))
    .sort((a, b) => a.label.localeCompare(b.label));
};

/** The longest a name after "@" can be while the picker stays open. */
const MAX_QUERY = 40;

/**
 * The "@…" being typed at the caret: where its "@" is and what follows it,
 * or null when the caret is not in one. The "@" must start the text or
 * follow a space or punctuation (not an e-mail address).
 */
export const mentionQueryAt = (text: string, caret: number): { start: number; query: string } | null => {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && /[\p{L}\p{N}_]/u.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (query.length > MAX_QUERY || /\n|\s\s|^\s/.test(query) || /[^\p{L}\p{M}\p{N} .'’-]/u.test(query)) return null;
  return { start: at, query };
};

/** People whose name contains the query (names starting with it first), at most `limit`. */
export const filterMentionPeople = (people: readonly MentionPerson[], query: string, limit = 8): MentionPerson[] => {
  const q = query.trim().toLowerCase();
  const starts: MentionPerson[] = [];
  const contains: MentionPerson[] = [];
  for (const person of people) {
    const label = person.label.toLowerCase();
    if (label.startsWith(q) || label.split(/\s+/).some((word) => word.startsWith(q))) starts.push(person);
    else if (label.includes(q)) contains.push(person);
  }
  return [...starts, ...contains].slice(0, limit);
};

/** Put "@Name " in place of the "@query" that ends at the caret. */
export const insertMention = (
  text: string,
  start: number,
  caret: number,
  label: string
): { text: string; caret: number } => {
  const inserted = `@${label} `;
  const rest = text.slice(caret).replace(/^ /, "");
  return { text: `${text.slice(0, start)}${inserted}${rest}`, caret: start + inserted.length };
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The text as it is stored: each "@Name" the user picked becomes `<@userId>`.
 * Longer names first ("@Ravi Shankar" before "@Ravi"); a name edited after
 * picking no longer matches and stays plain text. Typing a name without
 * picking it never mentions anyone.
 */
export const encodeMentions = (text: string, picked: readonly MentionPerson[]): string => {
  const byLabel = new Map<string, string>();
  for (const person of picked) byLabel.set(person.label, person.userId); // the latest pick of a name wins
  const labels = [...byLabel.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
  if (labels.length === 0) return text;
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_])@(${labels.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}_])`, "gu");
  return text.replace(pattern, (_whole, lead: string, label: string) => `${lead}${mentionToken(byLabel.get(label)!)}`);
};

/** A stored body as the user edits it: tokens back to "@Name", and who they were. */
export const decodeMentions = (
  body: string,
  nameOf: (userId: string) => string
): { text: string; picked: MentionPerson[] } => {
  const picked: MentionPerson[] = [];
  const text = replaceMentions(body, (userId) => {
    const label = nameOf(userId);
    if (!picked.some((p) => p.userId === userId)) picked.push({ userId, label });
    return `@${label}`;
  });
  return { text, picked };
};

/** Plain text of a stored body (pending messages, previews): "@Name" for each token. */
export const mentionsAsText = (body: string, nameOf: (userId: string) => string): string =>
  replaceMentions(body, (userId) => `@${nameOf(userId)}`);

interface MdNode {
  type: string;
  value?: string;
  data?: Record<string, unknown>;
  children?: MdNode[];
}

const TOKEN = /<@([a-fA-F0-9]{24})>/g;

/**
 * remark plugin: each `<@userId>` in the text becomes a "@Name" chip (a
 * span; no link, no HTML), highlighted when it is the reader. Code keeps the
 * token as written. Works with the hardened options of markdown-options.ts.
 */
export const remarkMentions =
  ({ nameOf, selfId }: { nameOf: (userId: string) => string; selfId: string | null }) =>
  (tree: MdNode) => {
    const walk = (node: MdNode) => {
      if (!node.children) return;
      node.children = node.children.flatMap((child): MdNode[] => {
        if (child.type !== "text" || !child.value || !child.value.includes("<@")) {
          walk(child);
          return [child];
        }
        const out: MdNode[] = [];
        let last = 0;
        for (const match of child.value.matchAll(TOKEN)) {
          const index = match.index ?? 0;
          if (index > last) out.push({ type: "text", value: child.value.slice(last, index) });
          const userId = match[1].toLowerCase();
          out.push({
            type: "mention",
            data: {
              hName: "span",
              hProperties: { className: userId === selfId ? ["chat-mention", "chat-mention-self"] : ["chat-mention"] },
            },
            children: [{ type: "text", value: `@${nameOf(userId)}` }],
          });
          last = index + match[0].length;
        }
        if (last === 0) return [child];
        if (last < child.value.length) out.push({ type: "text", value: child.value.slice(last) });
        return out;
      });
    };
    walk(tree);
  };
