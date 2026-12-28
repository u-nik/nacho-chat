import assert from "node:assert/strict";
import test from "node:test";
import { formatTimeIn } from "../../src/lib/format.ts";
import { composerAt, openComposer, openComposerStore } from "../../src/lib/open-composers.ts";
import { clockGap, profileActions, untilNextMinute } from "../../src/lib/profile-card.ts";
import { allowed, standing } from "./support/standing.mjs";

const WINTER = new Date("2026-12-27T13:20:30Z");
const SUMMER = new Date("2026-07-01T13:20:30Z");

test("the clock of another zone, in hours and minutes ahead or behind", () => {
  assert.deepEqual(clockGap("Europe/London", "Europe/Berlin", WINTER), { direction: "behind", hours: 1, minutes: 0 });
  assert.deepEqual(clockGap("Europe/Berlin", "Europe/London", WINTER), { direction: "ahead", hours: 1, minutes: 0 });
  assert.deepEqual(clockGap("Asia/Kolkata", "Europe/Berlin", WINTER), { direction: "ahead", hours: 4, minutes: 30 });
  assert.deepEqual(clockGap("Asia/Kathmandu", "UTC", WINTER), { direction: "ahead", hours: 5, minutes: 45 });
  assert.deepEqual(clockGap("Europe/Paris", "Europe/Berlin", WINTER), { direction: "same", hours: 0, minutes: 0 });
});

test("the difference is the one of today: daylight saving time does not begin everywhere, nor on the same day", () => {
  assert.deepEqual(clockGap("Asia/Kolkata", "Europe/Berlin", SUMMER), { direction: "ahead", hours: 3, minutes: 30 });
  // Between the changes in the USA and in Europe, New York is five hours behind Berlin instead of six.
  const march = new Date("2026-03-15T12:00:00Z");
  assert.deepEqual(clockGap("America/New_York", "Europe/Berlin", march), { direction: "behind", hours: 5, minutes: 0 });
  assert.deepEqual(clockGap("America/New_York", "Europe/Berlin", WINTER), {
    direction: "behind",
    hours: 6,
    minutes: 0,
  });
});

test("the difference holds across midnight and across the date line", () => {
  const newYear = new Date("2026-12-31T23:30:00Z");
  assert.deepEqual(clockGap("Asia/Tokyo", "UTC", newYear), { direction: "ahead", hours: 9, minutes: 0 });
  assert.deepEqual(clockGap("Pacific/Kiritimati", "Pacific/Pago_Pago", newYear), {
    direction: "ahead",
    hours: 25,
    minutes: 0,
  });
});

test("a zone the browser does not know gives no local time", () => {
  assert.equal(clockGap("Mars/Olympus", "Europe/Berlin", WINTER), null);
});

test("the time of day in a zone, as the language writes it", () => {
  assert.equal(formatTimeIn("de", WINTER, "Europe/Berlin"), "14:20");
  assert.match(formatTimeIn("en-US", WINTER, "Europe/London"), /^1:20\sPM$/u);
});

test("the local time moves on with the full minute", () => {
  assert.equal(untilNextMinute(WINTER.getTime()), 30_000);
  assert.equal(untilNextMinute(new Date("2026-12-27T13:20:00Z").getTime()), 60_000);
});

const ANNA = standing("member", {}, "anna");
const NOTHING = { message: false, mention: false, edit: false, manage: false };
const ben = (rest = {}) => ({ id: "ben", kind: "person", status: "active", held: { role: "member" }, ...rest });

test("one writes to and mentions whoever is active, a mention only where a composer is open", () => {
  assert.deepEqual(profileActions(ANNA, ben(), undefined, true), { ...NOTHING, message: true, mention: true });
  assert.deepEqual(profileActions(ANNA, ben(), undefined, false), { ...NOTHING, message: true });
  assert.deepEqual(profileActions(ANNA, ben({ kind: "bot" }), undefined, true), {
    ...NOTHING,
    message: true,
    mention: true,
  });
  assert.deepEqual(profileActions(ANNA, ben({ kind: "external" }), undefined, true), {
    ...NOTHING,
    message: true,
    mention: true,
  });
  assert.deepEqual(profileActions(ANNA, ben({ status: "deactivated" }), undefined, true), NOTHING);
  assert.deepEqual(profileActions(ANNA, ben({ status: "removed" }), undefined, true), NOTHING);
  // A mention knows only ID and name until the member is loaded.
  assert.deepEqual(profileActions(ANNA, { id: "ben" }, undefined, true), NOTHING);
});

test("one's own card leads to one's own profile and nowhere else", () => {
  const own = profileActions(
    standing("owner", {}, "anna"),
    ben({ id: "anna", held: { role: "owner" } }),
    undefined,
    true,
  );
  assert.deepEqual(own, { ...NOTHING, edit: true });
});

test("whoever may manage the member finds the way there", () => {
  const manages = (role, member) => profileActions(standing(role), ben(member), undefined, false).manage;
  assert.equal(manages("owner", { held: { role: "owner" } }), true);
  assert.equal(manages("admin", { held: { role: "member" } }), true);
  assert.equal(manages("admin", { held: { role: "owner" } }), false);
  assert.equal(manages("member", {}), false);
  assert.equal(manages("guest", {}), false);
  assert.equal(manages("owner", { status: "deactivated" }), true);
  // Whoever has left, a bot and somebody of another Space are not managed in the member list.
  assert.equal(manages("owner", { status: "removed" }), false);
  assert.equal(manages("owner", { kind: "bot" }), false);
  assert.equal(manages("owner", { kind: "external" }), false);
  // Until the member is loaded, nobody knows their role.
  assert.equal(manages("owner", { held: undefined }), false);
});

test("a role that allows managing members does, as far as it reaches itself", () => {
  const manager = allowed(["members.manage"]);
  const held = { role: "member", customRole: { id: "r-press", name: "Press" } };
  const manages = (permissions) =>
    profileActions(manager, ben({ held }), permissions && [{ id: "r-press", name: "Press", permissions }], false)
      .manage;
  assert.equal(profileActions(manager, ben(), undefined, false).manage, true);
  assert.equal(manages(["members.manage"]), true);
  assert.equal(manages(["messages.moderate"]), false);
  // Until the roles of the Space are loaded, nobody knows what this one allows.
  assert.equal(manages(undefined), false);
  assert.equal(profileActions(allowed(["members.invite"]), ben(), undefined, false).manage, false);
});

test("a name goes into the composer of its own place, as long as that is open", () => {
  const named = [];
  const composer = (conversationId, threadRootId) => ({
    place: { conversationId, threadRootId },
    mention: (pick) => named.push([conversationId, threadRootId, pick.name]),
  });
  const at = (conversationId, threadRootId) =>
    composerAt(openComposerStore.getState().composers, { conversationId, threadRootId });
  const closeConversation = openComposer(composer("general", null));
  const closeThread = openComposer(composer("general", "root"));
  at("general", null).mention({ kind: "member", id: "ben", name: "Ben" });
  at("general", "root").mention({ kind: "member", id: "ben", name: "Ben" });
  assert.deepEqual(named, [
    ["general", null, "Ben"],
    ["general", "root", "Ben"],
  ]);
  assert.equal(at("general", "other"), null);
  assert.equal(at("random", null), null);
  assert.equal(composerAt(openComposerStore.getState().composers, null), null);
  closeThread();
  assert.equal(at("general", "root"), null);
  assert.notEqual(at("general", null), null);
  closeConversation();
  assert.equal(at("general", null), null);
});
