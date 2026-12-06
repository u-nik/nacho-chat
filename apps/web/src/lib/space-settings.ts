import { SETTING_SWITCHES } from "../constants/space.ts";
import type { Schema, Space, SpaceSettingsDraft } from "../types/index.ts";
import { trimSpace } from "./text.ts";

// Die Felder des Formulars „Einstellungen“: Name, Icon und die Schalter nebeneinander.
export function settingsDraft(space: Space): SpaceSettingsDraft {
  return {
    name: space.name,
    icon: space.icon,
    membersMayInvite: space.settings.membersMayInvite,
    invitationLinksEnabled: space.settings.invitationLinksEnabled,
    membersMayCreateChannels: space.settings.membersMayCreateChannels,
    membersMayMentionChannel: space.settings.membersMayMentionChannel,
    searchLanguage: space.settings.searchLanguage,
  };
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
  if (changes.searchLanguage !== undefined) {
    settings.searchLanguage = changes.searchLanguage;
  }
  return {
    ...(changes.name === undefined ? {} : { name: trimSpace(changes.name) }),
    ...(changes.icon === undefined ? {} : { icon: trimSpace(changes.icon) }),
    ...(Object.keys(settings).length === 0 ? {} : { settings }),
  };
}
