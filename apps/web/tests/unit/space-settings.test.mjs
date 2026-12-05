import assert from "node:assert/strict";
import test from "node:test";
import { SETTING_SWITCHES } from "../../src/constants/space.ts";
import { changedFields } from "../../src/lib/record-form.ts";
import { settingsDraft, settingsUpdate } from "../../src/lib/space-settings.ts";

const SPACE = {
  id: "s1",
  etag: '"1"',
  slug: "team",
  name: "Team",
  icon: "🌮",
  settings: {
    membersMayInvite: false,
    membersMayCreateChannels: true,
    membersMayMentionChannel: true,
    invitationLinksEnabled: true,
  },
};

test("das Formular zeigt nur die Schalter, die schon etwas bewirken", () => {
  assert.deepEqual([...SETTING_SWITCHES], ["membersMayInvite", "invitationLinksEnabled", "membersMayCreateChannels"]);
  assert.deepEqual(Object.keys(settingsDraft(SPACE)).sort(), [
    "icon",
    "invitationLinksEnabled",
    "membersMayCreateChannels",
    "membersMayInvite",
    "name",
  ]);
});

test("das Recht für @channel geht nie an den Server, auch wenn sich alles andere ändert", () => {
  const draft = {
    name: "Neu",
    icon: "🚀",
    membersMayInvite: true,
    invitationLinksEnabled: false,
    membersMayCreateChannels: false,
  };
  const update = settingsUpdate(changedFields(settingsDraft(SPACE), draft));
  assert.deepEqual(update, {
    name: "Neu",
    icon: "🚀",
    settings: { membersMayInvite: true, invitationLinksEnabled: false, membersMayCreateChannels: false },
  });
});

test("der Schalter für Channels geht allein an den Server, wenn nur er sich ändert", () => {
  const draft = { ...settingsDraft(SPACE), membersMayCreateChannels: false };
  assert.deepEqual(settingsUpdate(changedFields(settingsDraft(SPACE), draft)), {
    settings: { membersMayCreateChannels: false },
  });
});

test("gesendet wird nur, was sich geändert hat, ohne Leerraum am Rand", () => {
  const draft = { ...settingsDraft(SPACE), name: "  Team Nacho\u0085 " };
  assert.deepEqual(settingsUpdate(changedFields(settingsDraft(SPACE), draft)), { name: "Team Nacho" });
  assert.deepEqual(settingsUpdate({ icon: " " }), { icon: "" });
  assert.deepEqual(settingsUpdate({}), {});
  assert.deepEqual(settingsUpdate({ invitationLinksEnabled: false }), { settings: { invitationLinksEnabled: false } });
});
