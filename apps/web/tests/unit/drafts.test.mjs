import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { SETTING_SWITCHES } from "../../src/constants/space.ts";
import {
  automaticZone,
  memberProfileDraft,
  memberProfileProblems,
  memberProfileUpdate,
  profileDraft,
  profileUpdate,
} from "../../src/lib/profile.ts";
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
  assert.equal(draft.invitationLinksEnabled, true);
});

test("without a change nothing goes to the server", () => {
  assert.deepEqual(settingsUpdate({}), {});
  assert.deepEqual(profileUpdate({}, { hoursEnabled: false, timeZone: "" }, "Europe/Berlin"), {});
});

test("only changed fields go to the server, switches bundled under settings", () => {
  const base = settingsDraft(SPACE);
  const draft = { ...base, name: "  Beta ", invitationLinksEnabled: false };
  assert.deepEqual(settingsUpdate(changedFields(base, draft)), {
    name: "Beta",
    settings: { invitationLinksEnabled: false },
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

const HOURS = { enabled: false, weekdays: ["monday", "friday"], from: "09:00", to: "17:00" };

// What the form sends for this draft, from a browser in Berlin.
const saved = (draft, account = ACCOUNT) =>
  profileUpdate(changedFields(profileDraft(account), draft), draft, "Europe/Berlin");

test("the profile sends name and language separately", () => {
  const base = profileDraft(ACCOUNT);
  assert.deepEqual(base, {
    name: "Ada",
    locale: "auto",
    notifyBrowser: true,
    notifyPush: true,
    notifyEmail: false,
    notifySound: false,
    // A pod of an earlier release names no working hours; the form does not show them then.
    timeZone: "",
    hoursEnabled: false,
    hoursWeekdays: [],
    hoursFrom: "",
    hoursTo: "",
    showLocalTime: true,
    showSeen: true,
  });
  assert.deepEqual(saved({ ...base, locale: "en" }), { locale: "en" });
  assert.deepEqual(saved({ ...base, name: " Ada L. " }), { name: "Ada L." });
  assert.deepEqual(saved(base), {});
});

test("of the notification methods only what changed goes out", () => {
  const base = profileDraft(ACCOUNT);
  assert.deepEqual(saved({ ...base, notifyPush: false }), {
    notifications: { push: false },
  });
  assert.deepEqual(saved({ ...base, notifyBrowser: false, notifyEmail: true }), {
    notifications: { browser: false, email: true },
  });
  // A switch that is back where it was is not a change.
  assert.deepEqual(saved({ ...base, notifyEmail: false }), {});
  assert.deepEqual(saved({ ...base, name: "Ada L.", notifyEmail: true }), {
    name: "Ada L.",
    notifications: { email: true },
  });
  // The sound goes with the notification methods.
  assert.deepEqual(saved({ ...base, notifySound: true }), {
    notifications: { sound: true },
  });
});

test("an account from a pod of an earlier release names no sound: it is off", () => {
  const { sound: _, ...earlier } = ACCOUNT.notifications;
  assert.equal(profileDraft({ ...ACCOUNT, notifications: earlier }).notifySound, false);
  assert.equal(profileDraft({ ...ACCOUNT, notifications: { ...earlier, sound: true } }).notifySound, true);
});

test("of the working hours only what changed and what is shown goes out", () => {
  const account = { ...ACCOUNT, timeZone: "Europe/Paris", timeZoneChosen: true, workingHours: HOURS };
  const base = profileDraft(account);
  assert.deepEqual(saved(base, account), {});
  assert.deepEqual(saved({ ...base, hoursEnabled: true }, account), { workingHours: { enabled: true } });
  assert.deepEqual(saved({ ...base, hoursEnabled: true, hoursWeekdays: ["sunday"], hoursTo: "02:00" }, account), {
    workingHours: { enabled: true, weekdays: ["sunday"], to: "02:00" },
  });
  // Changed while they were on, and switched off again before saving.
  assert.deepEqual(saved({ ...base, hoursWeekdays: [], hoursFrom: "" }, account), {});
  assert.deepEqual(saved({ ...base, timeZone: "Asia/Tokyo" }, account), { timeZone: "Asia/Tokyo" });
});

test("the zone the form names while none is chosen is the one the account goes by once it is saved", () => {
  const followed = { timeZone: "America/New_York", timeZoneChosen: false };
  assert.equal(automaticZone({}, {}, "Europe/Berlin"), "Europe/Berlin");
  assert.equal(automaticZone({ timeZone: null, timeZoneChosen: false }, {}, "Europe/Berlin"), "Europe/Berlin");
  assert.equal(automaticZone(followed, {}, "Europe/Berlin"), "America/New_York", "from another device");
  assert.equal(automaticZone(followed, { hoursEnabled: true }, "Europe/Berlin"), "Europe/Berlin");
  assert.equal(automaticZone(followed, { hoursEnabled: false }, "Europe/Berlin"), "America/New_York");
  // Chosen in another tab while this form was open.
  assert.equal(automaticZone({ ...followed, timeZoneChosen: true }, {}, "Europe/Berlin"), "Europe/Berlin");
});

test("working hours of an account without a time zone go by the one of the browser, which nobody chose", () => {
  const account = { ...ACCOUNT, timeZone: null, timeZoneChosen: false, workingHours: HOURS };
  const base = profileDraft(account);
  assert.deepEqual(saved({ ...base, hoursEnabled: true }, account), {
    timeZone: "Europe/Berlin",
    timeZoneChosen: false,
    workingHours: { enabled: true },
  });
  assert.deepEqual(saved({ ...base, hoursEnabled: true, timeZone: "UTC" }, account), {
    timeZone: "UTC",
    workingHours: { enabled: true },
  });
  assert.deepEqual(saved({ ...base, name: "Ada L." }, account), { name: "Ada L." });
});

test("a time zone that follows the browser can be chosen as it is, and then stays", () => {
  const account = { ...ACCOUNT, timeZone: "Europe/Berlin", timeZoneChosen: false, workingHours: HOURS };
  const base = profileDraft(account);
  assert.equal(base.timeZone, "", "nobody has chosen it");
  assert.deepEqual(saved({ ...base, timeZone: "Europe/Berlin" }, account), { timeZone: "Europe/Berlin" });
  assert.equal(profileDraft({ ...account, timeZoneChosen: true }).timeZone, "Europe/Berlin");
});

test("others see the local time unless the account says otherwise, and only the change goes out", () => {
  assert.equal(profileDraft(ACCOUNT).showLocalTime, true);
  const hidden = { ...ACCOUNT, showLocalTime: false };
  assert.equal(profileDraft(hidden).showLocalTime, false);
  const draft = { ...profileDraft(hidden), showLocalTime: true };
  assert.deepEqual(profileUpdate(changedFields(profileDraft(hidden), draft), draft, "Europe/Berlin"), {
    showLocalTime: true,
  });
});

test("others learn what was seen unless the account says otherwise, and only the change goes out", () => {
  assert.equal(profileDraft(ACCOUNT).showSeen, true);
  const shown = profileDraft({ ...ACCOUNT, showSeen: true });
  assert.deepEqual(saved({ ...shown, showSeen: false }), { showSeen: false });
  assert.equal(profileDraft({ ...ACCOUNT, showSeen: false }).showSeen, false);
});

test("the profile in a Space sends title and phone number only when they changed", () => {
  const member = { displayName: "Anna", title: "Design" };
  const draft = memberProfileDraft(member);
  assert.deepEqual(draft, { displayName: "Anna", title: "Design", phone: "" });
  assert.deepEqual(memberProfileUpdate(member, draft), {});
  assert.deepEqual(memberProfileUpdate(member, { ...draft, displayName: " Anna " }), {});
  assert.deepEqual(memberProfileUpdate(member, { ...draft, displayName: "Anni" }), { displayName: "Anni" });
  assert.deepEqual(memberProfileUpdate(member, { ...draft, phone: " 030 1234 " }), { phone: "030 1234" });
  // Emptied, the title is taken back.
  assert.deepEqual(memberProfileUpdate(member, { ...draft, title: " " }), { title: "" });
});

test("the profile in a Space holds as many characters as the server takes, counted as people see them", () => {
  const draft = { displayName: "", title: "😀".repeat(LIMITS.memberTitleLength), phone: "" };
  assert.deepEqual(memberProfileProblems(draft), { displayName: null, title: null, phone: null });
  const long = { ...draft, title: `${draft.title}!`, phone: "1".repeat(LIMITS.memberPhoneLength + 1) };
  assert.deepEqual(memberProfileProblems(long), { displayName: null, title: "too_long", phone: "too_long" });
});
