import { Schema, model, type InferSchemaType } from "mongoose";
import {
  CHANNEL_NAME_PATTERN,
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

export type ChannelDocument = InferSchemaType<typeof channelSchema> & { _id: unknown };
export const Channel = model("Channel", channelSchema);
