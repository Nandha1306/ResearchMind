import { Schema, Types, model, type InferSchemaType } from "mongoose";

/**
 * How far one user has read one channel (Phase 7, PR 4): messages newer than
 * `lastReadAt` written by someone else are unread.
 *
 * - Public channels: the marker is created the first time the user's channel
 *   list includes the channel (history from before then is not "unread").
 * - Private groups and direct messages: created when the user is added, so
 *   everything written after that counts.
 * - It only moves forward ($max), so a slow request cannot mark newer
 *   messages unread again.
 */
const channelReadSchema = new Schema(
  {
    workspaceId: { type: String, required: true },
    channelId: { type: Types.ObjectId, ref: "Channel", required: true },
    userId: { type: String, required: true },
    lastReadAt: { type: Date, required: true },
  },
  { timestamps: true }
);

channelReadSchema.index({ channelId: 1, userId: 1 }, { unique: true });
channelReadSchema.index({ workspaceId: 1, userId: 1 });

export type ChannelReadDocument = InferSchemaType<typeof channelReadSchema>;
export const ChannelRead = model("ChannelRead", channelReadSchema);
