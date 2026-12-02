import { z } from "zod";
import type { AgentReadTool } from "./types";
import { fetchBoards, type Board } from "./workspace-lookups";

const schema = z.object({});

type Args = z.infer<typeof schema>;
type Result = { boards: Board[]; total: number };

/** The workspace's task boards, so tasks can be proposed on the right one. */
export const listBoards: AgentReadTool<Args, Result> = {
  name: "list_boards",
  description: "List the workspace's task boards (id and name). Use it before proposing tasks on a specific board.",
  schema,
  kind: "read",
  async execute(_args, ctx) {
    const boards = await fetchBoards(ctx);
    return { boards, total: boards.length };
  },
  summarize: (result) => `${result.total} board(s)`,
};
