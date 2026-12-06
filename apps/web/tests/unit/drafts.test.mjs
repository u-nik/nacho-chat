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

test("das Profil schickt Name und Sprache je für sich", () => {
  const account = { id: "a1", etag: '"1"', email: "ada@example.com", name: "Ada", locale: "auto" };
  const base = profileDraft(account);
  assert.deepEqual(base, { name: "Ada", locale: "auto" });
  assert.deepEqual(profileUpdate(changedFields(base, { ...base, locale: "en" })), { locale: "en" });
  assert.deepEqual(profileUpdate(changedFields(base, { name: " Ada L. ", locale: "auto" })), { name: "Ada L." });
});
