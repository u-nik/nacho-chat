import assert from "node:assert/strict";
import test from "node:test";
import { SETTING_SWITCHES } from "../../src/constants/space.ts";
import { profileDraft, profileUpdate } from "../../src/lib/profile.ts";
import { changedFields } from "../../src/lib/record-form.ts";
import { settingsDraft, settingsUpdate } from "../../src/lib/space-settings.ts";

const SPACE = {
  id: "s1",
  etag: '"1"',
  slug: "alpha",
  name: "Alpha",
  icon: "🚀",
  settings: {
    membersMayInvite: false,
    membersMayCreateChannels: true,
    membersMayMentionChannel: true,
    invitationLinksEnabled: true,
    searchLanguage: "de",
  },
};

test("the settings draft holds name, icon, every switch and the search language", () => {
  const draft = settingsDraft(SPACE);
  assert.deepEqual(Object.keys(draft).sort(), ["icon", "name", "searchLanguage", ...SETTING_SWITCHES].sort());
  assert.equal(draft.name, "Alpha");
  assert.equal(draft.membersMayInvite, false);
});

test("without a change nothing goes to the server", () => {
  assert.deepEqual(settingsUpdate({}), {});
  assert.deepEqual(profileUpdate({}), {});
});

test("only changed fields go to the server, switches bundled under settings", () => {
  const base = settingsDraft(SPACE);
  const draft = { ...base, name: "  Beta ", membersMayInvite: true };
  assert.deepEqual(settingsUpdate(changedFields(base, draft)), {
    name: "Beta",
    settings: { membersMayInvite: true },
  });
});

test("a switched-off switch and a cleared icon are changes, not absences", () => {
  const base = settingsDraft(SPACE);
  const draft = { ...base, icon: "", invitationLinksEnabled: false };
  assert.deepEqual(settingsUpdate(changedFields(base, draft)), {
    icon: "",
    settings: { invitationLinksEnabled: false },
  });
});

const ACCOUNT = {
  id: "a1",
  etag: '"1"',
  email: "ada@example.com",
  name: "Ada",
  locale: "auto",
  notifications: { browser: true, push: true, email: false, sound: false },
};

test("the profile sends name and language separately", () => {
  const base = profileDraft(ACCOUNT);
  assert.deepEqual(base, {
    name: "Ada",
    locale: "auto",
    notifyBrowser: true,
    notifyPush: true,
    notifyEmail: false,
    notifySound: false,
  });
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, locale: "en" })), { locale: "en" });
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, name: " Ada L. " })), { name: "Ada L." });
  assert.deepEqual(profileUpdate(changedFields(base, base)), {});
});

test("of the notification methods only what changed goes out", () => {
  const base = profileDraft(ACCOUNT);
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, notifyPush: false })), {
    notifications: { push: false },
  });
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, notifyBrowser: false, notifyEmail: true })), {
    notifications: { browser: false, email: true },
  });
  // A switch that is back where it was is not a change.
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, notifyEmail: false })), {});
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, name: "Ada L.", notifyEmail: true })), {
    name: "Ada L.",
    notifications: { email: true },
  });
  // The sound goes with the notification methods.
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, notifySound: true })), {
    notifications: { sound: true },
  });
});

test("an account from a pod of an earlier release names no sound: it is off", () => {
  const { sound: _, ...earlier } = ACCOUNT.notifications;
  assert.equal(profileDraft({ ...ACCOUNT, notifications: earlier }).notifySound, false);
  assert.equal(profileDraft({ ...ACCOUNT, notifications: { ...earlier, sound: true } }).notifySound, true);
});
