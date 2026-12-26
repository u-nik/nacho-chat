import assert from "node:assert/strict";
import test from "node:test";
import {
  RECENT_STATUSES_MAX,
  STATUS_CHECK_MS,
  STATUS_ENDS,
  STATUS_SUGGESTIONS,
} from "../../src/constants/custom-status.ts";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  holdsOffer,
  latestStatusEnd,
  readRecentStatuses,
  sameLook,
  shownStatus,
  statusCheckDelay,
  statusDraft,
  statusEnding,
  statusEndsAt,
  statusProblems,
  statusUpdate,
  withOffer,
  withRecentStatus,
} from "../../src/lib/custom-status.ts";
import { timeDraft } from "../../src/lib/scheduling.ts";

const NO_TIME = { date: "", time: "" };
// A Thursday, in the time zone of the machine.
const NOW = new Date(2026, 9, 22, 14, 7, 30);

function draft(overrides = {}) {
  return { ...statusDraft(null, false, NOW), ...overrides };
}

test("a status shows until its end and not a moment longer", () => {
  const end = NOW.getTime();
  const status = { emoji: "🌴", text: "On vacation", expiresAt: new Date(end).toISOString() };
  assert.equal(shownStatus(status, end - 1), status);
  assert.equal(shownStatus(status, end), null);
  assert.equal(shownStatus({ ...status, expiresAt: null }, end)?.text, "On vacation");
  assert.equal(shownStatus(null, end), null);
  // A pod of an earlier release names none.
  assert.equal(shownStatus(undefined, end), null);
});

test("the page looks at the clock again at the end, and at least every minute before it", () => {
  assert.equal(statusCheckDelay(1000, 400), 600);
  assert.equal(statusCheckDelay(1000, 5000), 0);
  assert.equal(statusCheckDelay(10 * STATUS_CHECK_MS, 0), STATUS_CHECK_MS);
});

test("the ends on offer lie in the person's calendar", () => {
  const at = (end, now = NOW, time = NO_TIME) => statusEndsAt(end, time, now);
  assert.equal(at("never"), null);
  assert.deepEqual(at("halfHour"), new Date(2026, 9, 22, 14, 37));
  assert.deepEqual(at("hour"), new Date(2026, 9, 22, 15, 7));
  assert.deepEqual(at("fourHours"), new Date(2026, 9, 22, 18, 7));
  assert.deepEqual(at("today"), new Date(2026, 9, 23));
  assert.deepEqual(at("week"), new Date(2026, 9, 26));
  assert.deepEqual(at("custom", NOW, { date: "2026-12-24", time: "18:30" }), new Date(2026, 11, 24, 18, 30));
  assert.equal(at("custom"), null);
  // On a Sunday the week ends with the day, on a Monday it has just begun.
  assert.deepEqual(at("week", new Date(2026, 9, 25, 9)), new Date(2026, 9, 26));
  assert.deepEqual(at("week", new Date(2026, 9, 26, 9)), new Date(2026, 10, 2));
});

test("midnight stays midnight across a change of the clocks, and an hour is an hour", () => {
  const zone = process.env.TZ;
  process.env.TZ = "Europe/Berlin";
  try {
    // The night of the 25th has an hour more than usual.
    const saturday = new Date("2026-10-24T10:00:00Z");
    assert.equal(statusEndsAt("week", NO_TIME, saturday)?.toISOString(), "2026-10-25T23:00:00.000Z");
    const before = new Date("2026-10-25T00:30:00Z");
    assert.equal(statusEndsAt("hour", NO_TIME, before)?.toISOString(), "2026-10-25T01:30:00.000Z");
    assert.equal(statusEndsAt("today", NO_TIME, before)?.toISOString(), "2026-10-25T23:00:00.000Z");
  } finally {
    if (zone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = zone;
    }
  }
});

test("an end at midnight reads as the end of the day before", () => {
  const ending = (date) => statusEnding(date.toISOString(), NOW);
  assert.deepEqual(ending(new Date(2026, 9, 22, 18)), { kind: "time", at: new Date(2026, 9, 22, 18).toISOString() });
  assert.equal(ending(new Date(2026, 9, 23)).kind, "midnight");
  assert.deepEqual(ending(new Date(2026, 9, 26)), { kind: "day", at: new Date(2026, 9, 25).toISOString() });
  assert.equal(ending(new Date(2026, 9, 23, 0, 1)).kind, "time");
});

test("the form starts with the status the person has, and its end stays to the second", () => {
  const end = new Date(2026, 9, 22, 16, 30, 12);
  const status = { emoji: "📅", text: "In a meeting", expiresAt: end.toISOString() };
  const held = statusDraft(status, true, NOW);
  assert.deepEqual(held, { emoji: "📅", text: "In a meeting", end: "custom", time: timeDraft(end), pause: true });
  assert.deepEqual(statusUpdate(held, end, NOW), {
    emoji: "📅",
    text: "In a meeting",
    expiresAt: end.toISOString(),
    pauseNotifications: true,
  });
  // Another end counts to the minute, as the fields show it.
  assert.equal(statusUpdate(held, null, NOW).expiresAt, new Date(2026, 9, 22, 16, 30).toISOString());
  assert.deepEqual(statusDraft({ ...status, expiresAt: null }, true, NOW).pause, false);
  assert.equal(statusDraft(null, false, NOW).end, "never");
});

test("a suggestion fills the form; without an end nothing can be paused", () => {
  const paused = draft({ end: "hour", pause: true });
  const meeting = { emoji: "📅", text: "In a meeting", end: "hour" };
  assert.deepEqual(withOffer(paused, meeting, NOW), { ...paused, ...meeting });
  assert.equal(withOffer(paused, { ...meeting, end: "never" }, NOW).pause, false);
  // A time of one's own from an earlier day is no offer: the fields start in an hour.
  const custom = withOffer(paused, { ...meeting, end: "custom" }, NOW);
  assert.deepEqual(custom.time, { date: "2026-10-22", time: "15:07" });
});

test("a status needs an emoji or a text that fits, and an end that lies ahead", () => {
  const found = (overrides, kept = null) => statusProblems(draft(overrides), kept, NOW);
  assert.deepEqual(found({}), { text: "required", end: null });
  assert.equal(found({ text: "   " }).text, "required");
  assert.equal(found({ emoji: "🌴" }).text, null);
  assert.equal(found({ text: "ä".repeat(LIMITS.customStatusLength) }).text, null);
  // Characters count, not units, and not the whitespace at the edges.
  assert.equal(found({ text: ` ${"🌴".repeat(LIMITS.customStatusLength)} ` }).text, null);
  assert.equal(found({ text: "ä".repeat(LIMITS.customStatusLength + 1) }).text, "too_long");

  const custom = (date, time) => found({ text: "x", end: "custom", time: { date, time } }).end;
  assert.equal(custom("", ""), "invalid");
  assert.equal(custom("2026-10-22", "14:00"), "past");
  assert.equal(custom("2026-10-22", "14:08"), null);
  assert.equal(custom("2027-10-22", "14:00"), null);
  assert.equal(custom("2027-10-24", "14:00"), "too_late");
  assert.equal(found({ text: "x", end: "custom" }, new Date(NOW.getTime() - 1)).end, "past");
  assert.ok(latestStatusEnd(NOW) > new Date(2027, 9, 22));
  for (const end of STATUS_ENDS) {
    assert.equal(found({ text: "x", end }).end, null, end);
  }
});

test("the request carries the whole status, without an end and a pause where there is none", () => {
  assert.deepEqual(statusUpdate(draft({ text: "  On vacation " }), null, NOW), {
    emoji: "",
    text: "On vacation",
    expiresAt: null,
    pauseNotifications: false,
  });
  assert.deepEqual(statusUpdate(draft({ emoji: "🤒", end: "today", pause: true }), null, NOW), {
    emoji: "🤒",
    text: "",
    expiresAt: new Date(2026, 9, 23).toISOString(),
    pauseNotifications: true,
  });
});

test("the statuses used last come back, the latest first and each once", () => {
  let recent = [];
  for (const text of ["a", "b", "c", "d", "e", "f", "c"]) {
    recent = withRecentStatus(recent, { emoji: "🌴", text, end: "hour" });
  }
  assert.deepEqual(
    recent.map(({ text }) => text),
    ["c", "f", "e", "d", "b"],
  );
  assert.equal(recent.length, RECENT_STATUSES_MAX);
  assert.deepEqual(readRecentStatuses(JSON.stringify(recent)), recent);
  // Another end for the same look takes the place of the one before.
  assert.deepEqual(withRecentStatus(recent, { emoji: "🌴", text: "f", end: "never" })[0], {
    emoji: "🌴",
    text: "f",
    end: "never",
  });
  assert.equal(sameLook({ emoji: "🌴", text: "f" }, { emoji: "🤒", text: "f" }), false);
  // Without an emoji it shows the usual one, which the form holds once the status is set.
  assert.equal(
    withRecentStatus([{ emoji: "", text: "f", end: "hour" }], { emoji: "💬", text: "f", end: "never" }).length,
    1,
  );
});

test("the form holds an offer once emoji, text and end are the same", () => {
  const offer = { emoji: "💬", text: "back soon", end: "hour" };
  assert.equal(holdsOffer(draft({ text: "back soon", end: "hour" }), offer), true);
  assert.equal(holdsOffer(draft({ text: "back soon", end: "never" }), offer), false);
  assert.equal(holdsOffer(draft(), { emoji: "💬", text: "", end: "never" }), false, "an empty form is no status");
});

test("what is stored on the device and cannot be read counts as none", () => {
  const fine = { emoji: "", text: "back soon", end: "today" };
  assert.deepEqual(readRecentStatuses(null), []);
  assert.deepEqual(readRecentStatuses("{"), []);
  assert.deepEqual(readRecentStatuses('{"emoji":"🌴"}'), []);
  assert.deepEqual(
    readRecentStatuses(
      JSON.stringify([
        null,
        "🌴",
        { ...fine, end: "someday" },
        { ...fine, text: "" },
        { ...fine, text: 7 },
        { ...fine, text: "x".repeat(LIMITS.customStatusLength + 1) },
        { ...fine, more: true },
      ]),
    ),
    [fine],
  );
});

test("the suggestions are those of the specification", () => {
  assert.deepEqual(
    STATUS_SUGGESTIONS.map(({ kind, end }) => [kind, end]),
    [
      ["meeting", "hour"],
      ["commuting", "halfHour"],
      ["sick", "today"],
      ["vacation", "never"],
      ["remote", "today"],
    ],
  );
});
