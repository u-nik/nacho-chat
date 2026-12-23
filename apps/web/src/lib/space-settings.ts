import { SETTING_SWITCHES } from "../constants/space.ts";
import type { Schema, Space, SpaceSettingsDraft } from "../types/index.ts";
import { trimSpace } from "./text.ts";

// The fields of the "Settings" form: name, icon and the switches side by side.
export function settingsDraft(space: Space): SpaceSettingsDraft {
  return {
    name: space.name,
    icon: space.icon,
    membersMayInvite: space.settings.membersMayInvite,
    invitationLinksEnabled: space.settings.invitationLinksEnabled,
    membersMayCreateChannels: space.settings.membersMayCreateChannels,
    membersMayMentionChannel: space.settings.membersMayMentionChannel,
    // A server of the previous release does not know the switch: guests may not.
    guestsMayMentionChannel: space.settings.guestsMayMentionChannel === true,
    // A pod of the previous release does not name it; it is on by default.
    linkPreviews: space.settings.linkPreviews !== false,
    membersMayManageGroups: space.settings.membersMayManageGroups,
    // A pod of the previous release does not name it; it is on by default.
    membersMayAddEmoji: space.settings.membersMayAddEmoji !== false,
    // A pod of the previous release does not name it; bots were nobody's to manage then.
    membersMayManageBots: space.settings.membersMayManageBots === true,
    // A pod of the previous release does not name it; the Space is closed to applications by default.
    membersMayConnectApps: space.settings.membersMayConnectApps === true,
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
