import type { Schema } from "./schema";

export type Space = Schema<"Space">;
export type SpaceSettings = Schema<"SpaceSettings">;
export type InvitedSpace = Schema<"InvitedSpace">;
export type Role = Schema<"Role">;

// Der Entwurf im Formular „Einstellungen“: Name, Icon und die Schalter nebeneinander.
export interface SpaceSettingsDraft extends SpaceSettings, Record<string, unknown> {
  name: string;
  icon: string;
}
