import { getAsUser } from "../service-clients";
import type { AgentContext } from "./types";

export interface Board {
  boardId: string;
  name: string;
}

export interface Member {
  userId: string;
  name: string;
}

/** The workspace's task boards (oldest first, as task-service returns them), read as the user. */
export const fetchBoards = async (ctx: AgentContext): Promise<Board[]> => {
  const body = await getAsUser("task", `/api/tasks/workspaces/${encodeURIComponent(ctx.workspaceId)}/boards?limit=200`, ctx);
  return (Array.isArray(body.data) ? body.data : []).map((b: any) => ({
    boardId: String(b._id ?? b.id ?? ""),
    name: String(b.name ?? "Board"),
  }));
};

/** The workspace's members (id and name only), read as the user. */
export const fetchMembers = async (ctx: AgentContext): Promise<Member[]> => {
  const body = await getAsUser("workspace", `/api/workspaces/${encodeURIComponent(ctx.workspaceId)}/members`, ctx);
  return (Array.isArray(body.data) ? body.data : []).map((m: any) => ({
    userId: String(m.userId ?? ""),
    name: String(m.name ?? "Researcher"),
  }));
};

const normalise = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Match a person's name to exactly one member (case- and spacing-insensitive).
 * A full-name match wins; otherwise a unique first-name match. Anything else
 * (no match, or several) is "unmatched": the caller must not guess.
 * Pure; exported for tests.
 */
export const matchMember = (
  name: string,
  members: Member[]
): { member: Member } | { unmatched: "none" | "ambiguous" } => {
  const wanted = normalise(name);
  if (!wanted) return { unmatched: "none" };
  const full = members.filter((m) => normalise(m.name) === wanted);
  if (full.length === 1) return { member: full[0] };
  if (full.length > 1) return { unmatched: "ambiguous" };
  const first = members.filter((m) => normalise(m.name).split(" ")[0] === wanted);
  if (first.length === 1) return { member: first[0] };
  return { unmatched: first.length > 1 ? "ambiguous" : "none" };
};
