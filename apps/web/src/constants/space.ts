import type { components } from "../lib/api/schema";

// Suggestions in the "Icon" field; any other emoji can be typed.
export const SPACE_ICON_SUGGESTIONS = ["🌮", "🚀", "💬", "🏡", "🎨", "🧪", "📚", "🌱"] as const;

// The switches in the form, in its order.
export const SETTING_SWITCHES = [
  "membersMayInvite",
  "invitationLinksEnabled",
  "membersMayCreateChannels",
  "membersMayMentionChannel",
  "guestsMayMentionChannel",
] as const satisfies readonly (keyof components["schemas"]["SpaceSettings"])[];

export type SettingSwitch = (typeof SETTING_SWITCHES)[number];

// The languages in which a Space's search reduces words to their stem, in the order of the select.
export const SEARCH_LANGUAGES = ["de", "en"] as const satisfies readonly components["schemas"]["SearchLanguage"][];
