import type { Schema } from "./schema";

export type Account = Schema<"Account">;
export type LocaleSetting = Schema<"Locale">;
export type AccountInvitation = Schema<"AccountInvitation">;

// Der Entwurf im Formular „Profil“.
export interface ProfileDraft extends Record<string, unknown> {
  name: string;
  locale: LocaleSetting;
}
