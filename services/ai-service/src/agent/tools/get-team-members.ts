import { z } from "zod";
import { AGENT_LIST_LIMIT } from "../agent.config";
import { getAsUser } from "../service-clients";
import type { AgentReadTool } from "./types";

const schema = z.object({});

type Args = z.infer<typeof schema>;
type Member = { userId: string; name: string; isYou: boolean };
type Result = { members: Member[]; total: number };

/**
 * The workspace's members (id and name). Read as the user, so
 * workspace-service's rules apply; e-mail addresses are deliberately not
 * passed to the LLM at all.
 */
export const getTeamMembers: AgentReadTool<Args, Result> = {
  name: "get_team_members",
  description: "List the workspace's team members (user id and name). Use it to resolve task assignee ids to names.",
  schema,
  kind: "read",
  async execute(_args, ctx) {
    const body = await getAsUser("workspace", `/api/workspaces/${encodeURIComponent(ctx.workspaceId)}/members`, ctx);
    const rows: any[] = Array.isArray(body.data) ? body.data : [];
    const members = rows.slice(0, AGENT_LIST_LIMIT).map((m) => ({
      userId: String(m.userId ?? ""),
      name: String(m.name ?? "Researcher"),
      isYou: String(m.userId ?? "") === ctx.userId,
    }));
    return { members, total: rows.length };
  },
  summarize: (result) => `${result.total} team member(s)`,
};
