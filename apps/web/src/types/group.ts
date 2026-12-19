import type { Schema } from "./schema";

export type Group = Schema<"Group">;
export type GroupList = Schema<"GroupList">;
export type GroupRef = Schema<"GroupRef">;
export type GroupMember = Schema<"GroupMember">;
export type GroupMemberList = Schema<"GroupMemberList">;
export type CustomEmoji = Schema<"CustomEmoji">;
export type CustomEmojiList = Schema<"CustomEmojiList">;
export type CustomEmojiRef = Schema<"CustomEmojiRef">;

// The draft in the dialogs "Create group" and "Edit group".
export interface GroupDraft extends Record<string, unknown> {
  handle: string;
  name: string;
  description: string;
}
