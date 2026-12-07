import type { Schema } from "./schema";

export type Account = Schema<"Account">;
export type LocaleSetting = Schema<"Locale">;
export type AccountInvitation = Schema<"AccountInvitation">;
export type AccountDeletionCheck = Schema<"AccountDeletionCheck">;

// Der Entwurf im Formular „Profil“. Die drei Wege der Benachrichtigung stehen einzeln: Gespeichert wird nur, was sich geändert hat.
export interface ProfileDraft extends Record<string, unknown> {
  name: string;
  locale: LocaleSetting;
  notifyBrowser: boolean;
  notifyPush: boolean;
  notifyEmail: boolean;
}
