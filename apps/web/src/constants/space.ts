import type { components } from "../lib/api/schema";

// Suggestions in the "Icon" field; any other emoji can be typed.
export const SPACE_ICON_SUGGESTIONS = ["🌮", "🚀", "💬", "🏡", "🎨", "🧪", "📚", "🌱"] as const;

type SwitchKey = keyof components["schemas"]["SpaceSettings"];

// The switch about how people get in. What members and guests may is on the page of their role (constants/roles.ts).
export const INVITATION_SWITCHES = ["invitationLinksEnabled"] as const satisfies readonly SwitchKey[];

// The switches about what messages show; the form leaves out the previews where the installation does not offer them.
export const MESSAGE_SWITCHES = ["linkPreviews", "showSeen"] as const satisfies readonly SwitchKey[];

// The switch that opens the Space to connected applications; the form leaves it out where the installation has none.
export const APPLICATION_SWITCHES = ["membersMayConnectApps"] as const satisfies readonly SwitchKey[];

// The switch that allows messages that delete themselves (specification 3.7).
export const SELF_DELETING_SWITCHES = ["selfDeletingMessages"] as const satisfies readonly SwitchKey[];

// The switch for formulas in messages (specification 3.7).
export const FORMULA_SWITCHES = ["formulas"] as const satisfies readonly SwitchKey[];

// Every switch the form saves.
export const SETTING_SWITCHES = [
  ...INVITATION_SWITCHES,
  ...MESSAGE_SWITCHES,
  ...APPLICATION_SWITCHES,
  ...SELF_DELETING_SWITCHES,
  ...FORMULA_SWITCHES,
] as const;

export type SettingSwitch = (typeof SETTING_SWITCHES)[number];

// The languages in which a Space's search reduces words to their stem, in the order of the select.
export const SEARCH_LANGUAGES = ["de", "en"] as const satisfies readonly components["schemas"]["SearchLanguage"][];
