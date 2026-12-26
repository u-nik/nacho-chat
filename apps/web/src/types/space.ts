import type { SettingSwitch } from "@/constants/space";
import type { Schema } from "./schema";

export type Space = Schema<"Space">;
export type SpaceList = Schema<"SpaceList">;
export type SpaceSettings = Schema<"SpaceSettings">;
export type InvitedSpace = Schema<"InvitedSpace">;
export type Role = Schema<"Role">;
export type SearchLanguage = Schema<"SearchLanguage">;
export type SpaceUsage = Schema<"SpaceUsage">;
// A domain whose addresses may join the Space (docs/specification.md 3.34), and what a check of it came to.
export type SpaceDomain = Schema<"SpaceDomain">;
export type SpaceDomainCheck = Schema<"SpaceDomainCheck">;
// The four colors of one's own in a Space (docs/specification.md 3.16).
export type ThemeColors = Schema<"ThemeColors">;

// The draft in the "Settings" form: name, icon, the switches and the search language side by side.
export interface SpaceSettingsDraft extends Pick<SpaceSettings, SettingSwitch>, Record<string, unknown> {
  name: string;
  icon: string;
  searchLanguage: SearchLanguage;
}
