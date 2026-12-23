import type { components } from "../lib/api/schema";

// Suggestions in the "Icon" field; any other emoji can be typed.
export const SPACE_ICON_SUGGESTIONS = ["🌮", "🚀", "💬", "🏡", "🎨", "🧪", "📚", "🌱"] as const;

type SwitchKey = keyof components["schemas"]["SpaceSettings"];

// The switches about what members may do, in the order of the form.
export const RIGHT_SWITCHES = [
  "membersMayInvite",
  "invitationLinksEnabled",
  "membersMayCreateChannels",
  "membersMayMentionChannel",
  "guestsMayMentionChannel",
  "membersMayManageGroups",
  "membersMayAddEmoji",
  "membersMayManageBots",
] as const satisfies readonly SwitchKey[];

// The switches about what messages show; the form leaves them out where the installation does not offer them.
export const MESSAGE_SWITCHES = ["linkPreviews"] as const satisfies readonly SwitchKey[];

// The switch that opens the Space to connected applications; the form leaves it out where the installation has none.
export const APPLICATION_SWITCHES = ["membersMayConnectApps"] as const satisfies readonly SwitchKey[];

// Every switch the form saves.
export const SETTING_SWITCHES = [...RIGHT_SWITCHES, ...MESSAGE_SWITCHES, ...APPLICATION_SWITCHES] as const;

export type SettingSwitch = (typeof SETTING_SWITCHES)[number];

// The languages in which a Space's search reduces words to their stem, in the order of the select.
export const SEARCH_LANGUAGES = ["de", "en"] as const satisfies readonly components["schemas"]["SearchLanguage"][];
