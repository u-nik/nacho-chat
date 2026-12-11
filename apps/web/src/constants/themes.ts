import type { ThemeColors } from "../lib/theme.ts";

// Picking a preset stores its four colors, not its ID: a later change here changes nobody's Space.
export const THEME_PRESETS = [
  { id: "plum", colors: { navigation: "#3b1a3e", selected: "#6a3a6e", accent: "#d9822b", background: "#ffffff" } },
  { id: "forest", colors: { navigation: "#1e3a2c", selected: "#2f5e45", accent: "#3f9e5f", background: "#ffffff" } },
  { id: "ocean", colors: { navigation: "#10314f", selected: "#1f5a8a", accent: "#2e86de", background: "#ffffff" } },
  { id: "ember", colors: { navigation: "#4a1f17", selected: "#7a3426", accent: "#e0662f", background: "#fffaf7" } },
  { id: "sand", colors: { navigation: "#efe5d3", selected: "#d8c4a1", accent: "#a8641e", background: "#fffdf9" } },
  { id: "lagoon", colors: { navigation: "#dff1ee", selected: "#acd4cd", accent: "#12857a", background: "#ffffff" } },
  { id: "slate", colors: { navigation: "#2a323d", selected: "#435166", accent: "#4f8fd6", background: "#f6f8fa" } },
  { id: "midnight", colors: { navigation: "#0d1117", selected: "#243042", accent: "#8b6cf0", background: "#161b22" } },
  {
    id: "nightshade",
    colors: { navigation: "#17121c", selected: "#372b41", accent: "#d76fb0", background: "#1d1823" },
  },
] as const satisfies readonly { id: string; colors: ThemeColors }[];

export type ThemePresetId = (typeof THEME_PRESETS)[number]["id"];
