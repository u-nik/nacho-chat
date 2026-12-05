import type { SettingSwitch } from "@/constants/space";
import type { Schema } from "./schema";

export type Space = Schema<"Space">;
export type SpaceList = Schema<"SpaceList">;
export type SpaceSettings = Schema<"SpaceSettings">;
export type InvitedSpace = Schema<"InvitedSpace">;
export type Role = Schema<"Role">;

// Der Entwurf im Formular „Einstellungen“: Name, Icon und die Schalter nebeneinander.
export interface SpaceSettingsDraft extends Pick<SpaceSettings, SettingSwitch>, Record<string, unknown> {
  name: string;
  icon: string;
}
