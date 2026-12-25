import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { PAUSE_CHOICES, QUIET_CHECK_MS, QUIET_RETRY_MS } from "../../src/constants/quiet.ts";
import {
  followsBrowserZone,
  hoursProblems,
  hoursSpan,
  isQuiet,
  latestPause,
  mayDisturb,
  nextQuietChange,
  otherZone,
  PAUSE_MAX_MS,
  pauseChoices,
  pauseProblem,
  quietCheckDelay,
  quietNotice,
} from "../../src/lib/quiet.ts";

// A Tuesday, 12:00 UTC.
const NOW = Date.UTC(2030, 2, 5, 12);
const at = (minutes) => new Date(NOW + minutes * 60_000).toISOString();
const time = (overrides = {}) => ({
  until: null,
  reason: null,
  beginsAt: null,
  endedAt: null,
  notifyAnyway: false,
  ...overrides,
});

test("a quiet time ends and begins by itself, also before the account has loaded again", () => {
  assert.equal(isQuiet(undefined, NOW), false, "a pod of an earlier release names none");
  assert.equal(isQuiet(time(), NOW), false);
  assert.equal(isQuiet(time({ until: at(1), reason: "paused" }), NOW), true);
  assert.equal(isQuiet(time({ until: at(0), reason: "paused" }), NOW), false);
  assert.equal(isQuiet(time({ beginsAt: at(1) }), NOW), false);
  assert.equal(isQuiet(time({ beginsAt: at(0) }), NOW), true);
});

test("nothing from a quiet time makes itself heard, neither during it nor afterwards", () => {
  assert.equal(mayDisturb(undefined, at(0), NOW), true);
  assert.equal(mayDisturb(time(), at(0), NOW), true);
  assert.equal(mayDisturb(time({ until: at(1), reason: "paused" }), at(0), NOW), false);
  const over = time({ endedAt: at(-5) });
  assert.equal(mayDisturb(over, at(-6), NOW), false);
  assert.equal(mayDisturb(over, at(-5), NOW), false);
  assert.equal(mayDisturb(over, at(-4), NOW), true);
});

test("the page looks at the clock until the change has come, at least once a minute", () => {
  assert.equal(nextQuietChange(undefined), null);
  assert.equal(nextQuietChange(time()), null);
  assert.equal(nextQuietChange(time({ until: at(1) })), at(1));
  assert.equal(nextQuietChange(time({ beginsAt: at(2) })), at(2));
  assert.equal(quietCheckDelay(NOW + 1000, NOW), 1000);
  assert.equal(quietCheckDelay(NOW + 30 * 24 * 3600 * 1000, NOW), QUIET_CHECK_MS);
  // The server's clock is behind: the page asks again, but not without a break.
  assert.equal(quietCheckDelay(NOW, NOW), QUIET_RETRY_MS);
  assert.equal(quietCheckDelay(NOW - 5000, NOW), QUIET_RETRY_MS);
});

test("the time zone follows the browser until the person has chosen one", () => {
  const follows = (account) => followsBrowserZone({ name: "Anna", ...account }, "Europe/Berlin");
  assert.equal(follows({ timeZone: null, timeZoneChosen: false }), true);
  assert.equal(follows({ timeZone: "Asia/Tokyo", timeZoneChosen: false }), true);
  assert.equal(follows({ timeZone: "Europe/Berlin", timeZoneChosen: false }), false);
  assert.equal(follows({ timeZone: "Asia/Tokyo", timeZoneChosen: true }), false);
  assert.equal(follows({ name: "", timeZone: null, timeZoneChosen: false }), false, "the name comes first");
  assert.equal(follows({}), false, "a pod of an earlier release says nothing about it");
  assert.equal(followsBrowserZone({ name: "Anna", timeZone: null, timeZoneChosen: false }, ""), false);
});

test("a chosen time zone is named where the browser is in another one", () => {
  assert.equal(otherZone({ timeZone: "Asia/Tokyo", timeZoneChosen: true }, "Europe/Berlin"), "Asia/Tokyo");
  assert.equal(otherZone({ timeZone: "Europe/Berlin", timeZoneChosen: true }, "Europe/Berlin"), null);
  assert.equal(otherZone({ timeZone: "Asia/Tokyo", timeZoneChosen: false }, "Europe/Berlin"), null);
  assert.equal(otherZone({}, "Europe/Berlin"), null);
});

test("Monday is not on offer where tomorrow is Monday, on the clocks of the account", () => {
  const withoutMonday = PAUSE_CHOICES.filter((choice) => choice !== "monday");
  assert.deepEqual(pauseChoices("Europe/Berlin", new Date(NOW)), PAUSE_CHOICES);
  // Saturday, 20:00 UTC: in Tokyo it is Sunday already.
  const saturday = new Date(Date.UTC(2030, 2, 9, 20));
  assert.deepEqual(pauseChoices("Europe/Berlin", saturday), PAUSE_CHOICES);
  assert.deepEqual(pauseChoices("Asia/Tokyo", saturday), withoutMonday);
  const sunday = new Date(Date.UTC(2030, 2, 10, 12));
  assert.deepEqual(pauseChoices(null, sunday), withoutMonday);
  assert.equal(pauseChoices("Mars/Olympus", new Date(NOW)).length, PAUSE_CHOICES.length);
});

test("a pause of one's own ends ahead of now and within the limit", () => {
  const now = new Date(NOW);
  assert.equal(PAUSE_MAX_MS, LIMITS.notificationPauseMaxDays * 24 * 60 * 60 * 1000);
  assert.equal(pauseProblem(null, now), "invalid");
  assert.equal(pauseProblem(new Date(Number.NaN), now), "invalid");
  assert.equal(pauseProblem(now, now), "past");
  assert.equal(pauseProblem(new Date(NOW + 1), now), null);
  assert.equal(pauseProblem(latestPause(now), now), null);
  assert.equal(pauseProblem(new Date(NOW + PAUSE_MAX_MS + 1), now), "too_late");
});

test("working hours need a day and two times, but only while they are on", () => {
  const hours = { enabled: true, weekdays: ["monday"], from: "09:00", to: "17:00" };
  assert.deepEqual(hoursProblems(hours), {});
  assert.deepEqual(hoursProblems({ ...hours, weekdays: [], from: "", to: "24:00" }), {
    weekdays: "required",
    from: "required",
    to: "required",
  });
  assert.deepEqual(hoursProblems({ ...hours, enabled: false, weekdays: [], from: "" }), {});
});

test("a span that ends no later than it begins goes over midnight, or is the whole day", () => {
  assert.equal(hoursSpan({ from: "09:00", to: "17:00" }), "same_day");
  assert.equal(hoursSpan({ from: "22:00", to: "06:00" }), "next_day");
  assert.equal(hoursSpan({ from: "09:00", to: "09:00" }), "whole_day");
  assert.equal(hoursSpan({ from: "", to: "" }), "same_day", "a field without a time says nothing");
});

test("the menu says which of the two keeps the person undisturbed, and that they are notified anyway", () => {
  assert.equal(quietNotice(undefined, NOW), null);
  assert.equal(quietNotice(time(), NOW), null);
  assert.deepEqual(quietNotice(time({ until: at(5), reason: "paused" }), NOW), { kind: "paused", until: at(5) });
  assert.deepEqual(quietNotice(time({ until: at(5), reason: "working_hours" }), NOW), {
    kind: "outside",
    until: at(5),
  });
  assert.equal(quietNotice(time({ until: at(-1), reason: "paused" }), NOW), null, "it has ended since");
  assert.deepEqual(quietNotice(time({ notifyAnyway: true, beginsAt: at(5) }), NOW), { kind: "anyway" });
});
