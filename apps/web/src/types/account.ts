import type { Schema } from "./schema";

export type Account = Schema<"Account">;
export type LocaleSetting = Schema<"Locale">;
export type AccountInvitation = Schema<"AccountInvitation">;
export type AccountDeletionCheck = Schema<"AccountDeletionCheck">;

// The draft in the "Profile" form. The three ways of notification are separate: only what has changed is saved.
export interface ProfileDraft extends Record<string, unknown> {
  name: string;
  locale: LocaleSetting;
  notifyBrowser: boolean;
  notifyPush: boolean;
  notifyEmail: boolean;
}
