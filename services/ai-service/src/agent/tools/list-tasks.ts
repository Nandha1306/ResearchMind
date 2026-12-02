import { z } from "zod";
import { AGENT_LIST_LIMIT } from "../agent.config";
import { getAsUser } from "../service-clients";
import type { AgentReadTool } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

const schema = z.object({
  status: z.enum(["todo", "in_progress", "done"]).optional().describe("Only tasks with this status"),
  assignee_id: z.string().max(100).optional().describe("Only tasks assigned to this user id (from get_team_members)"),
  overdue_only: z.boolean().optional().describe("Only tasks whose due date has passed and that are not done"),
  due_within_days: z
    .number()
    .int()
    .min(0)
    .max(365)
    .optional()
    .describe("Only tasks due between now and this many days from now"),
});

type Args = z.infer<typeof schema>;
type TaskRow = {
  taskId: string;
  title: string;
  status: string;
  priority: string;
  assigneeId: string | null;
  dueDate: string | null;
  isSubtask: boolean;
};
type Result = { tasks: TaskRow[]; total: number; truncated: boolean; today: string };

/** Pure filter (exported for tests). `now` is injectable. */
export const filterTasks = (rows: TaskRow[], args: Args, now: number = Date.now()): TaskRow[] =>
  rows.filter((t) => {
    if (args.status && t.status !== args.status) return false;
    if (args.assignee_id && t.assigneeId !== args.assignee_id) return false;
    const due = t.dueDate ? Date.parse(t.dueDate) : NaN;
    if (args.overdue_only && !(Number.isFinite(due) && due < now && t.status !== "done")) return false;
    if (args.due_within_days !== undefined) {
      if (!Number.isFinite(due) || due < now || due > now + args.due_within_days * DAY_MS) return false;
    }
    return true;
  });

/** The workspace's tasks, filtered in ai-service (task-service lists by board only). */
export const listTasks: AgentReadTool<Args, Result> = {
  name: "list_tasks",
  description:
    "List the workspace's tasks with status, priority, assignee id and due date. Filters: status, assignee_id, overdue_only, due_within_days. Use get_team_members to turn assignee ids into names.",
  schema,
  kind: "read",
  async execute(args, ctx) {
    const body = await getAsUser(
      "task",
      `/api/tasks/workspaces/${encodeURIComponent(ctx.workspaceId)}/tasks?limit=500`,
      ctx
    );
    const rows: TaskRow[] = (Array.isArray(body.data) ? body.data : []).map((t: any) => ({
      taskId: String(t._id ?? t.id ?? ""),
      title: String(t.title ?? ""),
      status: String(t.status ?? ""),
      priority: String(t.priority ?? ""),
      assigneeId: t.assigneeId ? String(t.assigneeId) : null,
      dueDate: t.dueDate ? new Date(t.dueDate).toISOString() : null,
      isSubtask: Boolean(t.parentTaskId),
    }));
    const matching = filterTasks(rows, args);
    return {
      tasks: matching.slice(0, AGENT_LIST_LIMIT),
      total: matching.length,
      truncated: matching.length > AGENT_LIST_LIMIT || Boolean(body.meta?.hasMore),
      today: new Date().toISOString().slice(0, 10),
    };
  },
  summarize: (result) => `${result.total} task(s) found${result.truncated ? " (list truncated)" : ""}`,
};
