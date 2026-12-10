import type { SettingSwitch } from "@/constants/space";
import type { Schema } from "./schema";

export type Space = Schema<"Space">;
export type SpaceList = Schema<"SpaceList">;
export type SpaceSettings = Schema<"SpaceSettings">;
export type InvitedSpace = Schema<"InvitedSpace">;
export type Role = Schema<"Role">;
export type SearchLanguage = Schema<"SearchLanguage">;
export type SpaceUsage = Schema<"SpaceUsage">;

// The draft in the "Settings" form: name, icon, the switches and the search language side by side.
export interface SpaceSettingsDraft extends Pick<SpaceSettings, SettingSwitch>, Record<string, unknown> {
  name: string;
  icon: string;
  searchLanguage: SearchLanguage;
}
