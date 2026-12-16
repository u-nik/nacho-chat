import type { Schema } from "./schema";

// Channels shared with another Space (docs/specification.md 3.27).
export type ConversationShare = Schema<"ConversationShare">;
export type ChannelInvitation = Schema<"ChannelInvitation">;
export type ChannelInvitationPreview = Schema<"ChannelInvitationPreview">;
export type SharedChannel = Schema<"SharedChannel">;
