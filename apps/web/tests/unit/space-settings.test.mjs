import assert from "node:assert/strict";
import test from "node:test";
import { GUEST_SWITCHES, MEMBER_SWITCHES } from "../../src/constants/roles.ts";
import { SETTING_SWITCHES } from "../../src/constants/space.ts";
import { changedFields } from "../../src/lib/record-form.ts";
import { settingsDraft, settingsUpdate } from "../../src/lib/space-settings.ts";
import { hasFormulas } from "../../src/lib/spaces.ts";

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
    selfDeletingMessages: false,
    formulas: false,
    invitationLinksEnabled: true,
    linkPreviews: true,
    showSeen: true,
    searchLanguage: "de",
  },
};

test("the form shows every setting that is not on the page of a role: the switches and the search language", () => {
  const ofRoles = [...Object.values(MEMBER_SWITCHES), ...Object.values(GUEST_SWITCHES)];
  assert.deepEqual([...SETTING_SWITCHES, ...ofRoles, "searchLanguage"].sort(), Object.keys(SPACE.settings).sort());
  assert.deepEqual(Object.keys(settingsDraft(SPACE)).sort(), [
    "formulas",
    "icon",
    "invitationLinksEnabled",
    "linkPreviews",
    "membersMayConnectApps",
    "name",
    "searchLanguage",
    "selfDeletingMessages",
    "showSeen",
  ]);
});

test("if everything changes, everything goes to the server", () => {
  const draft = {
    name: "Neu",
    icon: "🚀",
    invitationLinksEnabled: false,
    linkPreviews: false,
    showSeen: false,
    membersMayConnectApps: true,
    selfDeletingMessages: true,
    formulas: true,
    searchLanguage: "en",
  };
  const update = settingsUpdate(changedFields(settingsDraft(SPACE), draft));
  assert.deepEqual(update, {
    name: "Neu",
    icon: "🚀",
    settings: {
      invitationLinksEnabled: false,
      linkPreviews: false,
      showSeen: false,
      membersMayConnectApps: true,
      selfDeletingMessages: true,
      formulas: true,
      searchLanguage: "en",
    },
  });
});

test("a pod of the previous release names no switch for applications: the space is closed, as by default", () => {
  const { membersMayConnectApps, ...older } = SPACE.settings;
  assert.equal(settingsDraft({ ...SPACE, settings: older }).membersMayConnectApps, false);
  assert.equal(
    settingsDraft({ ...SPACE, settings: { ...older, membersMayConnectApps: true } }).membersMayConnectApps,
    true,
  );
});

test("a pod of the previous release does not say whether what was seen is shown: it is, as by default", () => {
  const { showSeen, ...older } = SPACE.settings;
  assert.equal(settingsDraft({ ...SPACE, settings: older }).showSeen, true);
  assert.equal(settingsDraft({ ...SPACE, settings: { ...older, showSeen: false } }).showSeen, false);
});

test("a pod of the previous release names no switch for self-deleting messages: the space allows none, as by default", () => {
  const { selfDeletingMessages, ...older } = SPACE.settings;
  assert.equal(settingsDraft({ ...SPACE, settings: older }).selfDeletingMessages, false);
});

test("a pod of the previous release names no switch for formulas: the space has none, as by default", () => {
  const { formulas, ...older } = SPACE.settings;
  assert.equal(settingsDraft({ ...SPACE, settings: older }).formulas, false);
  assert.equal(hasFormulas({ settings: older }), false);
  assert.equal(hasFormulas({ settings: { ...older, formulas: true } }), true);
});

test("the search language goes to the server alone if only it changes", () => {
  const draft = { ...settingsDraft(SPACE), searchLanguage: "en" };
  assert.deepEqual(settingsUpdate(changedFields(settingsDraft(SPACE), draft)), {
    settings: { searchLanguage: "en" },
  });
});

test("only what changed is sent, without whitespace at the edges", () => {
  const draft = { ...settingsDraft(SPACE), name: "  Team Nacho\u0085 " };
  assert.deepEqual(settingsUpdate(changedFields(settingsDraft(SPACE), draft)), { name: "Team Nacho" });
  assert.deepEqual(settingsUpdate({ icon: " " }), { icon: "" });
  assert.deepEqual(settingsUpdate({}), {});
  assert.deepEqual(settingsUpdate({ invitationLinksEnabled: false }), { settings: { invitationLinksEnabled: false } });
});

test("a pod of the previous release does not name the switch for link previews: it counts as on", () => {
  const { linkPreviews: _, ...older } = SPACE.settings;
  assert.equal(settingsDraft({ ...SPACE, settings: older }).linkPreviews, true);
});
