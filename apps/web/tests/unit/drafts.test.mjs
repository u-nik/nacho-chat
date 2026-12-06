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

test("der Entwurf der Einstellungen führt Name, Icon, jeden Schalter und die Suchsprache", () => {
  const draft = settingsDraft(SPACE);
  assert.deepEqual(Object.keys(draft).sort(), ["icon", "name", "searchLanguage", ...SETTING_SWITCHES].sort());
  assert.equal(draft.name, "Alpha");
  assert.equal(draft.membersMayInvite, false);
});

test("ohne Änderung geht nichts an den Server", () => {
  assert.deepEqual(settingsUpdate({}), {});
  assert.deepEqual(profileUpdate({}), {});
});

test("nur geänderte Felder gehen an den Server, Schalter gebündelt unter settings", () => {
  const base = settingsDraft(SPACE);
  const draft = { ...base, name: "  Beta ", membersMayInvite: true };
  assert.deepEqual(settingsUpdate(changedFields(base, draft)), {
    name: "Beta",
    settings: { membersMayInvite: true },
  });
});

test("ein abgeschalteter Schalter und ein geleertes Icon sind Änderungen, kein Fehlen", () => {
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
  notifications: { browser: true, push: true, email: false },
};

test("das Profil schickt Name und Sprache je für sich", () => {
  const base = profileDraft(ACCOUNT);
  assert.deepEqual(base, { name: "Ada", locale: "auto", notifyBrowser: true, notifyPush: true, notifyEmail: false });
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, locale: "en" })), { locale: "en" });
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, name: " Ada L. " })), { name: "Ada L." });
  assert.deepEqual(profileUpdate(changedFields(base, base)), {});
});

test("von den Wegen der Benachrichtigung geht nur hinaus, was sich geändert hat", () => {
  const base = profileDraft(ACCOUNT);
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, notifyPush: false })), {
    notifications: { push: false },
  });
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, notifyBrowser: false, notifyEmail: true })), {
    notifications: { browser: false, email: true },
  });
  // Ein Schalter, der wieder steht wie vorher, ist keine Änderung.
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, notifyEmail: false })), {});
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, name: "Ada L.", notifyEmail: true })), {
    name: "Ada L.",
    notifications: { email: true },
  });
});
