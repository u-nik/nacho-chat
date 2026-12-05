import type { components } from "../lib/api/schema";

// Vorschläge im Feld „Icon“; jedes andere Emoji lässt sich eintippen.
export const SPACE_ICON_SUGGESTIONS = ["🌮", "🚀", "💬", "🏡", "🎨", "🧪", "📚", "🌱"] as const;

// Die Schalter im Formular, in seiner Reihenfolge; die für Channels und `@channel` kommen mit dem Chat (M2) und werden bis dahin weder gezeigt noch gesendet.
export const SETTING_SWITCHES = [
  "membersMayInvite",
  "invitationLinksEnabled",
] as const satisfies readonly (keyof components["schemas"]["SpaceSettings"])[];

export type SettingSwitch = (typeof SETTING_SWITCHES)[number];
