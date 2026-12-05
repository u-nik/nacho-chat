import { SETTING_SWITCHES } from "../constants/space.ts";
import type { Schema, Space, SpaceSettingsDraft } from "../types/index.ts";

// Die Felder des Formulars „Einstellungen“: Name, Icon und die Schalter nebeneinander.
export function settingsDraft(space: Space): SpaceSettingsDraft {
  return { name: space.name, icon: space.icon, ...space.settings };
}

// Nur was sich geändert hat, geht an den Server: So bleibt stehen, was andere inzwischen an anderen Feldern gespeichert haben.
export function settingsUpdate(changes: Partial<SpaceSettingsDraft>): Schema<"SpaceUpdate"> {
  const settings: Schema<"SpaceSettingsUpdate"> = {};
  for (const key of SETTING_SWITCHES) {
    const value = changes[key];
    if (value !== undefined) {
      settings[key] = value;
    }
  }
  return {
    ...(changes.name === undefined ? {} : { name: changes.name.trim() }),
    ...(changes.icon === undefined ? {} : { icon: changes.icon.trim() }),
    ...(Object.keys(settings).length === 0 ? {} : { settings }),
  };
}
