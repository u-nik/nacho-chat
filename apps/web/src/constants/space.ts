import type { components } from "../lib/api/schema";

// Vorschläge im Feld „Icon“; jedes andere einzelne Emoji lässt sich eintippen.
export const SPACE_ICON_SUGGESTIONS = ["🌮", "🚀", "💬", "🏡", "🎨", "🧪", "📚", "🌱"] as const;

// Die Schalter der Einstellungen eines Space, in der Reihenfolge des Formulars.
export const SETTING_SWITCHES = [
  "membersMayInvite",
  "membersMayCreateChannels",
  "membersMayMentionChannel",
  "invitationLinksEnabled",
] as const satisfies readonly (keyof components["schemas"]["SpaceSettings"])[];
