import type { Schema } from "./schema";

export type Account = Schema<"Account">;
export type LocaleSetting = Schema<"Locale">;
// The skin tone in which an account wants emoji that have one; `none` is the neutral one.
export type EmojiSkinTone = Schema<"EmojiSkinTone">;
// Light or dark for the account; `system` follows the browser.
export type ColorScheme = Schema<"ColorScheme">;
export type AccountInvitation = Schema<"AccountInvitation">;
export type JoinableSpace = Schema<"JoinableSpace">;
export type AccountDeletionCheck = Schema<"AccountDeletionCheck">;
// The sign-in of the account where Nacho signs people in itself: password, one-time codes, linked providers.
export type AccountSecurity = Schema<"AccountSecurity">;
export type OneTimeCodeSetup = Schema<"OneTimeCodeSetup">;
// A passkey as the settings show it.
export type Passkey = Schema<"Passkey">;
// What `navigator.credentials` takes and answers, as JSON (src/lib/passkeys.ts).
export type PasskeyCreationOptions = Schema<"PasskeyCreationOptions">;
export type PasskeyRequestOptions = Schema<"PasskeyRequestOptions">;
export type PasskeyAttestation = Schema<"PasskeyAttestation">;
export type PasskeyAssertion = Schema<"PasskeyAssertion">;
// What a sign-in may ask for after the password.
export type SecondFactor = Schema<"SecondFactor">;
// A setting of the web client that the account keeps for all of its devices, such as the keyboard shortcuts.
export type ClientSetting = Schema<"ClientSetting">;
export type ClientSettingKey = Schema<"ClientSettingKey">;

// The draft in the "Profile" form. The three ways of notification, the sound and each part of the working hours are
// separate: only what has changed is saved.
export interface ProfileDraft extends Record<string, unknown> {
  name: string;
  locale: LocaleSetting;
  notifyBrowser: boolean;
  notifyPush: boolean;
  notifyEmail: boolean;
  notifySound: boolean;
  // Empty while the account has none.
  timeZone: string;
  hoursEnabled: boolean;
  hoursWeekdays: Schema<"Weekday">[];
  hoursFrom: string;
  hoursTo: string;
  showLocalTime: boolean;
  showSeen: boolean;
}
