import type { NextFunction, Request, Response } from "express";
import { getWorkspaceAccess } from "../../../../packages/shared/auth/workspace-membership";
import { AppError } from "../../../../packages/shared/errors/AppError";

/** What the route handlers need to know about the caller. */
export interface ChatCaller {
  userId: string;
  workspaceId: string;
  isOwner: boolean;
}

/**
 * Every chat route is workspace-scoped (`/api/chat/workspaces/:workspaceId/...`).
 * The check is live (workspace-service) on every request, like task-service:
 * a removed member loses access immediately. Non-members get 403; channels
 * and messages are then always looked up WITH this workspace id, so an id
 * from another workspace is a 404.
 */
export const requireWorkspaceMember = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = (req as Request & { user?: { userId?: string } }).user;
    const userId = user?.userId;
    if (!userId) throw new AppError("Authentication required", 401);

    const workspaceId = String(req.params.workspaceId ?? "");
    const { isMember, isOwner } = await getWorkspaceAccess(workspaceId, req.headers.authorization);
    if (!isMember) throw new AppError("You are not a member of this workspace", 403);

    const caller: ChatCaller = { userId, workspaceId, isOwner };
    res.locals.caller = caller;
    next();
  } catch (error) {
    next(error);
  }
};

export const callerOf = (res: Response): ChatCaller => {
  const caller = res.locals.caller as ChatCaller | undefined;
  if (!caller) throw new AppError("Authentication required", 401);
  return caller;
};
