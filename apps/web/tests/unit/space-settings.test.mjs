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
    guestsMayMentionChannel: false,
    membersMayManageBots: false,
    membersMayManageGroups: false,
    membersMayAddEmoji: true,
    membersMayConnectApps: false,
    invitationLinksEnabled: true,
    linkPreviews: true,
    searchLanguage: "de",
  },
};

test("the form shows every setting: the switches and the search language", () => {
  assert.deepEqual([...SETTING_SWITCHES, "searchLanguage"].sort(), Object.keys(SPACE.settings).sort());
  assert.deepEqual(Object.keys(settingsDraft(SPACE)).sort(), [
    "guestsMayMentionChannel",
    "icon",
    "invitationLinksEnabled",
    "linkPreviews",
    "membersMayAddEmoji",
    "membersMayConnectApps",
    "membersMayCreateChannels",
    "membersMayInvite",
    "membersMayManageBots",
    "membersMayManageGroups",
    "membersMayMentionChannel",
    "name",
    "searchLanguage",
  ]);
});

test("if everything changes, everything goes to the server", () => {
  const draft = {
    name: "Neu",
    icon: "🚀",
    membersMayInvite: true,
    invitationLinksEnabled: false,
    membersMayCreateChannels: false,
    membersMayMentionChannel: false,
    guestsMayMentionChannel: true,
    membersMayManageBots: true,
    linkPreviews: false,
    membersMayManageGroups: true,
    membersMayAddEmoji: false,
    membersMayConnectApps: true,
    searchLanguage: "en",
  };
  const update = settingsUpdate(changedFields(settingsDraft(SPACE), draft));
  assert.deepEqual(update, {
    name: "Neu",
    icon: "🚀",
    settings: {
      membersMayInvite: true,
      invitationLinksEnabled: false,
      membersMayCreateChannels: false,
      membersMayMentionChannel: false,
      guestsMayMentionChannel: true,
      membersMayManageBots: true,
      linkPreviews: false,
      membersMayManageGroups: true,
      membersMayAddEmoji: false,
      membersMayConnectApps: true,
      searchLanguage: "en",
    },
  });
});

test("a pod of the previous release names no switch for emoji: members may add them, as by default", () => {
  const { membersMayAddEmoji, ...older } = SPACE.settings;
  assert.equal(settingsDraft({ ...SPACE, settings: older }).membersMayAddEmoji, true);
  assert.equal(
    settingsDraft({ ...SPACE, settings: { ...older, membersMayAddEmoji: false } }).membersMayAddEmoji,
    false,
  );
});

test("a pod of the previous release names no switch for applications: the space is closed, as by default", () => {
  const { membersMayConnectApps, ...older } = SPACE.settings;
  assert.equal(settingsDraft({ ...SPACE, settings: older }).membersMayConnectApps, false);
  assert.equal(
    settingsDraft({ ...SPACE, settings: { ...older, membersMayConnectApps: true } }).membersMayConnectApps,
    true,
  );
});

test("the switch for groups goes to the server alone if only it changes", () => {
  const draft = { ...settingsDraft(SPACE), membersMayManageGroups: true };
  assert.deepEqual(settingsUpdate(changedFields(settingsDraft(SPACE), draft)), {
    settings: { membersMayManageGroups: true },
  });
});

test("the search language goes to the server alone if only it changes", () => {
  const draft = { ...settingsDraft(SPACE), searchLanguage: "en" };
  assert.deepEqual(settingsUpdate(changedFields(settingsDraft(SPACE), draft)), {
    settings: { searchLanguage: "en" },
  });
});

test("the switch for @channel goes to the server alone if only it changes", () => {
  const draft = { ...settingsDraft(SPACE), membersMayMentionChannel: false };
  assert.deepEqual(settingsUpdate(changedFields(settingsDraft(SPACE), draft)), {
    settings: { membersMayMentionChannel: false },
  });
});

test("the switch for guests and @channel goes to the server alone if only it changes", () => {
  const draft = { ...settingsDraft(SPACE), guestsMayMentionChannel: true };
  assert.deepEqual(settingsUpdate(changedFields(settingsDraft(SPACE), draft)), {
    settings: { guestsMayMentionChannel: true },
  });
});

test("a server of the previous release does not know the switch for guests: it counts as off", () => {
  const { guestsMayMentionChannel, ...older } = SPACE.settings;
  assert.equal(settingsDraft({ ...SPACE, settings: older }).guestsMayMentionChannel, false);
});

test("the switch for channels goes to the server alone if only it changes", () => {
  const draft = { ...settingsDraft(SPACE), membersMayCreateChannels: false };
  assert.deepEqual(settingsUpdate(changedFields(settingsDraft(SPACE), draft)), {
    settings: { membersMayCreateChannels: false },
  });
});

test("only what changed is sent, without whitespace at the edges", () => {
  const draft = { ...settingsDraft(SPACE), name: "  Team Nacho\u0085 " };
  assert.deepEqual(settingsUpdate(changedFields(settingsDraft(SPACE), draft)), { name: "Team Nacho" });
  assert.deepEqual(settingsUpdate({ icon: " " }), { icon: "" });
  assert.deepEqual(settingsUpdate({}), {});
  assert.deepEqual(settingsUpdate({ invitationLinksEnabled: false }), { settings: { invitationLinksEnabled: false } });
});

test("a space of a server that does not know bots yet leaves them to owners and admins", () => {
  const { membersMayManageBots: _, ...older } = SPACE.settings;
  assert.equal(settingsDraft({ ...SPACE, settings: older }).membersMayManageBots, false);
});

test("a pod of the previous release does not name the switch for link previews: it counts as on", () => {
  const { linkPreviews: _, ...older } = SPACE.settings;
  assert.equal(settingsDraft({ ...SPACE, settings: older }).linkPreviews, true);
});
