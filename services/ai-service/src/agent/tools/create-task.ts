import { z } from "zod";
import { MAX_TASK_DESCRIPTION_LENGTH, MAX_TASK_TITLE_LENGTH } from "../../../../../packages/validation/schemas/task.schema";
import { AgentToolError, type AgentWriteTool } from "./types";
import { fetchBoards, fetchMembers, matchMember } from "./workspace-lookups";

const schema = z.object({
  title: z.string().trim().min(1).max(MAX_TASK_TITLE_LENGTH).describe("Short task title"),
  description: z.string().max(MAX_TASK_DESCRIPTION_LENGTH).optional().describe("Optional details"),
  assignee_name: z
    .string()
    .max(100)
    .optional()
    .describe("Name of the team member to assign (as listed by get_team_members); omit if unknown"),
  due_date: z
    .string()
    .max(40)
    .optional()
    .describe("Due date as YYYY-MM-DD (or a full ISO date-time); omit if none"),
  priority: z.enum(["low", "medium", "high"]).optional().describe("Default medium"),
  board_name: z.string().max(100).optional().describe("Board to put the task on (from list_boards); default: the first board"),
});

type Args = z.infer<typeof schema>;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MIN_DUE = Date.parse("2000-01-01T00:00:00.000Z");
const MAX_DUE = Date.parse("2100-12-31T23:59:59.999Z");

/**
 * A due date as task-service stores it: an ISO date-time in UTC. A plain
 * YYYY-MM-DD becomes midnight UTC of that day (ARC-003). Pure; exported for tests.
 */
export const normaliseDueDate = (value: string): string => {
  const trimmed = value.trim();
  const ms = DATE_ONLY.test(trimmed) ? Date.parse(`${trimmed}T00:00:00.000Z`) : Date.parse(trimmed);
  if (!Number.isFinite(ms) || ms < MIN_DUE || ms > MAX_DUE) {
    throw new AgentToolError(`Invalid due date "${trimmed.slice(0, 40)}"; use YYYY-MM-DD.`);
  }
  if (DATE_ONLY.test(trimmed) && new Date(ms).toISOString().slice(0, 10) !== trimmed) {
    throw new AgentToolError(`Invalid due date "${trimmed}" (no such day).`);
  }
  return new Date(ms).toISOString();
};

/**
 * Proposes a task (Phase 5, PR 2). Nothing is created here: the assignee name
 * and the board are resolved to ids, and the task is created only when the
 * user approves (POST /api/ai/agent/runs/:runId/approve), with the user's
 * own token, through task-service's bulk route.
 */
export const createTask: AgentWriteTool<Args> = {
  name: "create_task",
  description:
    "Propose a new task on the workspace's task board. The task is NOT created until the user approves it. Give a clear title; optionally a description, assignee name, due date (YYYY-MM-DD), priority and board name.",
  schema,
  kind: "write",
  actionType: "create_task",
  async propose(args, ctx) {
    const warnings: string[] = [];

    const boards = await fetchBoards(ctx);
    if (boards.length === 0) {
      throw new AgentToolError("This workspace has no task board yet. The user must create one on the Tasks page first.");
    }
    let board = boards[0];
    if (args.board_name?.trim()) {
      const wanted = args.board_name.trim().toLowerCase();
      const found = boards.find((b) => b.name.trim().toLowerCase() === wanted);
      if (found) board = found;
      else warnings.push(`Board "${args.board_name.trim().slice(0, 100)}" was not found; using "${board.name}".`);
    }

    let assigneeId: string | null = null;
    let assigneeName: string | null = null;
    if (args.assignee_name?.trim()) {
      const match = matchMember(args.assignee_name, await fetchMembers(ctx));
      if ("member" in match) {
        assigneeId = match.member.userId;
        assigneeName = match.member.name;
      } else {
        warnings.push(
          match.unmatched === "ambiguous"
            ? `Several members match "${args.assignee_name.trim().slice(0, 100)}"; the task will be unassigned.`
            : `No member matches "${args.assignee_name.trim().slice(0, 100)}"; the task will be unassigned.`
        );
      }
    }

    const dueDate = args.due_date?.trim() ? normaliseDueDate(args.due_date) : null;
    const priority = args.priority ?? "medium";
    const title = args.title.trim();

    const parts = [`Create task "${title.slice(0, 120)}" on "${board.name.slice(0, 60)}"`];
    if (assigneeName) parts.push(`assigned to ${assigneeName.slice(0, 60)}`);
    if (dueDate) parts.push(`due ${dueDate.slice(0, 10)}`);
    parts.push(`priority ${priority}`);

    return {
      args: {
        boardId: board.boardId,
        boardName: board.name,
        title,
        description: args.description ?? "",
        priority,
        assigneeId,
        assigneeName,
        dueDate,
      },
      preview: parts.join(", "),
      warnings,
    };
  },
};
