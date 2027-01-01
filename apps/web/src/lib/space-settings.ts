import { SETTING_SWITCHES } from "../constants/space.ts";
import type { Schema, Space, SpaceSettingsDraft } from "../types/index.ts";
import { hasFormulas } from "./spaces.ts";
import { trimSpace } from "./text.ts";

// The fields of the "Settings" form: name, icon and the switches side by side. What members and guests may is saved on
// the page of their role (lib/roles.ts).
export function settingsDraft(space: Space): SpaceSettingsDraft {
  return {
    name: space.name,
    icon: space.icon,
    invitationLinksEnabled: space.settings.invitationLinksEnabled,
    // A pod of the previous release does not name them; both are on by default.
    linkPreviews: space.settings.linkPreviews !== false,
    showSeen: space.settings.showSeen !== false,
    // A pod of the previous release does not name it; the Space is closed to applications by default.
    membersMayConnectApps: space.settings.membersMayConnectApps === true,
    // Likewise: nobody sends a message that deletes itself by default.
    selfDeletingMessages: space.settings.selfDeletingMessages === true,
    formulas: hasFormulas(space),
    searchLanguage: space.settings.searchLanguage,
  };
}

// Only what has changed goes to the server: this keeps what others have saved in other fields in the meantime.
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
