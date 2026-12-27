import type { Schema } from "./schema";

export type Conversation = Schema<"Conversation">;
export type ConversationList = Schema<"ConversationList">;
export type ConversationKind = Schema<"ConversationKind">;
export type ConversationMembership = Schema<"ConversationMembership">;
export type MemberRef = Schema<"MemberRef">;
// The status a member gives themselves (specification 3.13).
export type CustomStatus = Schema<"CustomStatus">;
export type ReadState = Schema<"ReadState">;
export type UnreadCounts = Schema<"UnreadCounts">;

export type ConversationMember = Schema<"ConversationMember">;

// The draft in the "Create channel" dialog.
export interface ChannelCreateDraft {
  name: string;
  private: boolean;
  topic: string;
  description: string;
}

// The draft in a channel's form: its details and properties side by side. `addExistingMembers` belongs to no stored
// field; it only accompanies the step to default channel.
export interface ChannelDraft extends Record<string, unknown> {
  name: string;
  topic: string;
  description: string;
  private: boolean;
  default: boolean;
  main: boolean;
  archived: boolean;
  // Only certain people may post; with it, `repliesRestricted` says whether only they may reply in threads too.
  postingRestricted: boolean;
  repliesRestricted: boolean;
  addExistingMembers: boolean;
}
