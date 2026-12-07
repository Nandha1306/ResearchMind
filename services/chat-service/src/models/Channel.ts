import { Schema, model, type InferSchemaType } from "mongoose";
import {
  CHANNEL_NAME_PATTERN,
  CHANNEL_TYPES,
  MAX_CHANNEL_DESCRIPTION_LENGTH,
  MAX_CHANNEL_NAME_LENGTH,
} from "../../../../packages/validation/schemas/chat.schema";

/**
 * A chat channel inside one workspace (Phase 7).
 *
 * - `workspaceId` and `createdBy` are strings, like every other service
 *   (task-service, document-service): ids from other services, not refs.
 * - Each workspace has exactly one default channel (`#general`, isDefault),
 *   created on first use; it cannot be archived.
 * - Archived channels are kept (history stays readable) and keep their name.
 * - `type` (PR 4): `public` (every member; channels stored before PR 4 have
 *   no type and are public), `private` (a group: `memberIds`) or `dm` (two
 *   people: `memberIds`, named `dm-<id>-<id>` with the ids sorted, so the
 *   unique name index allows one direct conversation per pair).
 * - Private groups and direct messages are visible to `memberIds` only.
 */
const channelSchema = new Schema(
  {
    workspaceId: { type: String, required: true },
    name: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: MAX_CHANNEL_NAME_LENGTH,
      match: CHANNEL_NAME_PATTERN,
    },
    description: { type: String, default: "", trim: true, maxlength: MAX_CHANNEL_DESCRIPTION_LENGTH },
    createdBy: { type: String, required: true },
    isDefault: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
    type: { type: String, enum: CHANNEL_TYPES, default: "public" },
    memberIds: { type: [String], default: undefined },
  },
  { timestamps: true }
);

// Names are unique within a workspace (archived channels included).
channelSchema.index({ workspaceId: 1, name: 1 }, { unique: true });
// At most one default channel per workspace, so two first visits racing to
// create #general cannot both succeed.
channelSchema.index(
  { workspaceId: 1, isDefault: 1 },
  { unique: true, partialFilterExpression: { isDefault: true } }
);

// "Which private groups and direct messages is this user in?"
channelSchema.index({ workspaceId: 1, memberIds: 1 });

export type ChannelDocument = InferSchemaType<typeof channelSchema> & { _id: unknown };
export const Channel = model("Channel", channelSchema);
