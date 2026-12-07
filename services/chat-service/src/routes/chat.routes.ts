import { Router } from "express";
import { authenticate } from "../../../../packages/shared/auth/authenticate";
import { validate } from "../../../../packages/validation/validation";
import {
  addMembersSchema,
  createChannelSchema,
  openDirectMessageSchema,
  editMessageSchema,
  reactionSchema,
  sendMessageSchema,
  updateChannelSchema,
} from "../../../../packages/validation/schemas/chat.schema";
import { requireWorkspaceMember } from "../middlewares/workspace.middleware";
import {
  addMembersHandler,
  createChannelHandler,
  listChannelsHandler,
  markReadHandler,
  openDirectMessageHandler,
  removeMemberHandler,
  updateChannelHandler,
} from "../controllers/channel.controller";
import {
  deleteMessageHandler,
  editMessageHandler,
  listMessagesHandler,
  sendMessageHandler,
  toggleReactionHandler,
} from "../controllers/message.controller";

/*
 * Mounted at /api/chat. Every route is workspace-scoped: authenticate, then a
 * live membership check (workspace-service), then the body is validated.
 * Who may change what (creator, author, owner) and who may see a private
 * group or direct message (its members) is decided in the services.
 */
const router = Router();
const member = [authenticate, requireWorkspaceMember];

router.get("/workspaces/:workspaceId/channels", ...member, listChannelsHandler);
router.post("/workspaces/:workspaceId/channels", ...member, validate(createChannelSchema), createChannelHandler);
router.patch(
  "/workspaces/:workspaceId/channels/:channelId",
  ...member,
  validate(updateChannelSchema),
  updateChannelHandler
);

router.post(
  "/workspaces/:workspaceId/channels/:channelId/members",
  ...member,
  validate(addMembersSchema),
  addMembersHandler
);
router.delete("/workspaces/:workspaceId/channels/:channelId/members/:userId", ...member, removeMemberHandler);
router.post("/workspaces/:workspaceId/channels/:channelId/read", ...member, markReadHandler);
router.post("/workspaces/:workspaceId/dms", ...member, validate(openDirectMessageSchema), openDirectMessageHandler);

router.get("/workspaces/:workspaceId/channels/:channelId/messages", ...member, listMessagesHandler);
router.post(
  "/workspaces/:workspaceId/channels/:channelId/messages",
  ...member,
  validate(sendMessageSchema),
  sendMessageHandler
);
router.patch("/workspaces/:workspaceId/messages/:messageId", ...member, validate(editMessageSchema), editMessageHandler);
router.delete("/workspaces/:workspaceId/messages/:messageId", ...member, deleteMessageHandler);
router.post(
  "/workspaces/:workspaceId/messages/:messageId/reactions",
  ...member,
  validate(reactionSchema),
  toggleReactionHandler
);

export default router;
