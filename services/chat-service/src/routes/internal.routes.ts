import { Router, Request, Response } from "express";
import { requireInternalServiceToken } from "../../../../packages/shared/auth/internal-auth.middleware";
import { asyncHandler } from "../../../../packages/shared/errors/asyncHandler";
import { AppError } from "../../../../packages/shared/errors/AppError";
import { SERVER_EVENTS } from "../realtime/events";
import { emitToChannelAudience, removeMemberSockets, removeUserFromChannel } from "../realtime/realtime";
import { removeFromWorkspaceGroups } from "../services/channel.service";

/**
 * Service-to-service routes, mounted at /internal -- outside /api/chat, so
 * the gateway never routes here. Shared-secret authentication
 * (INTERNAL_SERVICE_TOKEN, compared in constant time; refused when unset).
 */
const router = Router();

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/**
 * A member was removed from a workspace (called by workspace-service after
 * the removal): their open sockets leave that workspace's rooms at once, so
 * they stop receiving its messages, and they are taken out of its private
 * groups (their direct messages stay, so the other person keeps the history).
 * REST access already ended with the removal (membership is checked live on
 * every request and every join).
 */
router.post(
  "/workspaces/:workspaceId/members/:userId/disconnect",
  requireInternalServiceToken,
  asyncHandler(async (req: Request, res: Response) => {
    const workspaceId = String(req.params.workspaceId);
    const userId = String(req.params.userId);
    if (!OBJECT_ID.test(workspaceId) || !OBJECT_ID.test(userId)) {
      throw new AppError("Invalid workspace or user id", 400);
    }
    const sockets = await removeMemberSockets(workspaceId, userId);
    const groups = await removeFromWorkspaceGroups(workspaceId, userId);
    for (const channel of groups) {
      emitToChannelAudience(channel, SERVER_EVENTS.channelUpdated, { channel });
      await removeUserFromChannel(workspaceId, String(channel._id), userId);
    }
    res.status(200).json({ success: true, data: { sockets, groups: groups.length } });
  })
);

export default router;
