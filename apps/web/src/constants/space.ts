import type { components } from "../lib/api/schema";

// Vorschläge im Feld „Icon“; jedes andere Emoji lässt sich eintippen.
export const SPACE_ICON_SUGGESTIONS = ["🌮", "🚀", "💬", "🏡", "🎨", "🧪", "📚", "🌱"] as const;

// Die Schalter im Formular, in seiner Reihenfolge; der für `@channel` kommt mit den Mentions (M3) und wird bis dahin weder gezeigt noch gesendet.
export const SETTING_SWITCHES = [
  "membersMayInvite",
  "invitationLinksEnabled",
  "membersMayCreateChannels",
] as const satisfies readonly (keyof components["schemas"]["SpaceSettings"])[];

export type SettingSwitch = (typeof SETTING_SWITCHES)[number];
