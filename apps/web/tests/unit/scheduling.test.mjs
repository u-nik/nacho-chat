import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { formatDue, formatWeekday } from "../../src/lib/format.ts";
import {
  dateInputValue,
  draftInstant,
  failureOf,
  inOneHour,
  latestSchedule,
  localInstant,
  newlyFailed,
  reminderTimes,
  SCHEDULE_MAX_MS,
  SCHEDULE_MIN_MS,
  schedulableInstant,
  scheduledCounts,
  scheduledIn,
  scheduleProblem,
  suggestedTimes,
  timeDraft,
  timeInputValue,
  withoutScheduled,
  withScheduled,
} from "../../src/lib/scheduling.ts";

function scheduled(overrides = {}) {
  return {
    id: "s1",
    conversationId: "c1",
    threadRootId: null,
    clientId: "k1",
    body: "Später",
    mentions: [],
    mentionsAll: false,
    attachments: [],
    sendAt: "2030-03-06T08:00:00.000Z",
    state: "pending",
    failure: null,
    etag: '"1"',
    createdAt: "2030-03-05T12:00:00.000Z",
    ...overrides,
  };
}

function kinds(times) {
  return times.map((time) => time.kind);
}

test("the suggestions: in one hour to the minute, tomorrow at nine, next Monday at nine", () => {
  // Tuesday, 5 March 2030, 14:20:35 in the time zone the tests run in.
  const now = new Date(2030, 2, 5, 14, 20, 35);
  const times = suggestedTimes(now);
  assert.deepEqual(kinds(times), ["inOneHour", "tomorrow", "monday"]);
  assert.equal(times[0].at.getTime(), new Date(2030, 2, 5, 15, 20).getTime());
  assert.equal(times[1].at.getTime(), new Date(2030, 2, 6, 9, 0).getTime());
  assert.equal(times[2].at.getTime(), new Date(2030, 2, 11, 9, 0).getTime());
  assert.equal(times[2].at.getDay(), 1);
});

test("on a Monday the suggestion is the Monday after, on a Sunday there is none besides tomorrow", () => {
  const monday = suggestedTimes(new Date(2030, 2, 11, 8, 0));
  assert.equal(monday[2].at.getTime(), new Date(2030, 2, 18, 9, 0).getTime());
  const sunday = suggestedTimes(new Date(2030, 2, 10, 20, 0));
  assert.deepEqual(kinds(sunday), ["inOneHour", "tomorrow"]);
  assert.equal(sunday[1].at.getDay(), 1);
});

test("a reminder is offered in 30 minutes, one and three hours, tomorrow at nine and on Monday at nine", () => {
  // Tuesday, 5 March 2030.
  const times = reminderTimes(new Date(2030, 2, 5, 22, 20, 35));
  assert.deepEqual(kinds(times), ["inHalfAnHour", "inOneHour", "inThreeHours", "tomorrow", "monday"]);
  assert.deepEqual(
    times.map((time) => time.at.getTime()),
    [
      new Date(2030, 2, 5, 22, 50),
      new Date(2030, 2, 5, 23, 20),
      new Date(2030, 2, 6, 1, 20),
      new Date(2030, 2, 6, 9, 0),
      new Date(2030, 2, 11, 9, 0),
    ].map((at) => at.getTime()),
  );
  // On a Sunday, tomorrow is that Monday.
  assert.deepEqual(kinds(reminderTimes(new Date(2030, 2, 10, 20, 0))), [
    "inHalfAnHour",
    "inOneHour",
    "inThreeHours",
    "tomorrow",
  ]);
  // Every one of them may be set: the server takes what is at least a minute away.
  const now = new Date(2030, 2, 5, 14, 20, 59, 999);
  assert.ok(reminderTimes(now).every((time) => scheduleProblem(time.at, now) === null));
});

test("in a while is counted in time that passes, also when an hour comes twice", () => {
  const zone = process.env.TZ;
  process.env.TZ = "Europe/Berlin";
  try {
    // The night daylight saving time ends: 0:30, then 2:50 the first time around and 2:50 again an hour later.
    for (const now of ["2030-10-26T22:30:40Z", "2030-10-27T00:50:40Z", "2030-10-27T01:50:40Z"].map(
      (at) => new Date(at),
    )) {
      const minute = Math.floor(now.getTime() / 60_000);
      assert.deepEqual(
        reminderTimes(now)
          .slice(0, 3)
          .map((time) => time.at.getTime() / 60_000 - minute),
        [30, 60, 180],
        now.toISOString(),
      );
      assert.equal(inOneHour(now).getTime() / 60_000 - minute, 60);
    }
  } finally {
    if (zone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = zone;
    }
  }
});

test("late in the evening, one hour later is the next day; tomorrow stays the next calendar day", () => {
  const times = suggestedTimes(new Date(2030, 11, 31, 23, 30));
  assert.equal(times[0].at.getTime(), new Date(2031, 0, 1, 0, 30).getTime());
  assert.equal(times[1].at.getTime(), new Date(2031, 0, 1, 9, 0).getTime());
});

test("tomorrow at nine stays nine across a change to daylight saving time", () => {
  for (const now of [new Date(2030, 2, 30, 12, 0), new Date(2030, 9, 26, 12, 0)]) {
    const tomorrow = suggestedTimes(now)[1].at;
    assert.equal(tomorrow.getHours(), 9);
    assert.equal(tomorrow.getMinutes(), 0);
    assert.equal(tomorrow.getDate(), now.getDate() + 1);
  }
});

test("every suggestion lies within the bounds the server accepts", () => {
  for (let day = 0; day < 7; day += 1) {
    for (const hour of [0, 8, 9, 23]) {
      const now = new Date(2030, 2, 4 + day, hour, 59, 59);
      for (const time of suggestedTimes(now)) {
        assert.equal(scheduleProblem(time.at, now), null, `${time.kind} from ${now.toString()}`);
      }
    }
  }
});

test("a time is at least a minute and at most the limit of days ahead", () => {
  const now = new Date(2030, 2, 5, 12, 0, 0);
  const at = (ms) => new Date(now.getTime() + ms);
  assert.equal(SCHEDULE_MIN_MS, LIMITS.scheduleMinSeconds * 1000);
  assert.equal(SCHEDULE_MAX_MS, LIMITS.scheduleMaxDays * 24 * 60 * 60 * 1000);
  assert.equal(scheduleProblem(at(SCHEDULE_MIN_MS), now), null);
  assert.equal(scheduleProblem(at(SCHEDULE_MIN_MS - 1), now), "too_soon");
  assert.equal(scheduleProblem(at(-60_000), now), "too_soon");
  assert.equal(scheduleProblem(at(SCHEDULE_MAX_MS), now), null);
  assert.equal(scheduleProblem(latestSchedule(now), now), null);
  assert.equal(scheduleProblem(at(SCHEDULE_MAX_MS + 1), now), "too_late");
  assert.equal(scheduleProblem(null, now), "invalid");
  assert.equal(scheduleProblem(new Date(Number.NaN), now), "invalid");
});

test("only fields that name a time within the bounds go out", () => {
  const now = new Date(2030, 2, 5, 12, 0, 30);
  assert.equal(
    schedulableInstant({ date: "2030-03-05", time: "12:02" }, now)?.getTime(),
    new Date(2030, 2, 5, 12, 2).getTime(),
  );
  assert.equal(schedulableInstant({ date: "2030-03-05", time: "12:01" }, now), null);
  assert.equal(schedulableInstant({ date: "2030-03-05", time: "" }, now), null);
  assert.equal(schedulableInstant({ date: "2030-12-31", time: "12:00" }, now), null);
});

test("date and time fields name an instant in the browser's time zone", () => {
  const at = new Date(2030, 2, 5, 7, 4);
  assert.equal(dateInputValue(at), "2030-03-05");
  assert.equal(timeInputValue(at), "07:04");
  assert.equal(localInstant("2030-03-05", "07:04")?.getTime(), at.getTime());
  assert.equal(localInstant(dateInputValue(at), timeInputValue(at))?.getTime(), at.getTime());
  assert.equal(localInstant("2030-03-05", "07:04:30")?.getTime(), new Date(2030, 2, 5, 7, 4, 30).getTime());
});

test("the fields of an instant name it again; an unreadable instant leaves them empty", () => {
  const at = inOneHour(new Date(2030, 2, 5, 23, 15, 42));
  assert.equal(at.getTime(), new Date(2030, 2, 6, 0, 15).getTime());
  assert.deepEqual(timeDraft(at), { date: "2030-03-06", time: "00:15" });
  assert.equal(draftInstant(timeDraft(at))?.getTime(), at.getTime());
  assert.deepEqual(timeDraft(new Date(Number.NaN)), { date: "", time: "" });
  assert.equal(draftInstant({ date: "", time: "" }), null);
});

test("an empty field or a day that does not exist names no instant", () => {
  assert.equal(localInstant("", "07:04"), null);
  assert.equal(localInstant("2030-03-05", ""), null);
  assert.equal(localInstant("2030-02-31", "07:04"), null);
  assert.equal(localInstant("2030-13-01", "07:04"), null);
  assert.equal(localInstant("2030-03-05", "24:00"), null);
  assert.equal(localInstant("2030-03-05", "07:60"), null);
  assert.equal(localInstant("5.3.2030", "07:04"), null);
  assert.equal(localInstant("2030-03-05", "7 Uhr"), null);
});

test("an unknown reason for a failure counts as the general one", () => {
  assert.equal(failureOf({ failure: "archived" }), "archived");
  assert.equal(failureOf({ failure: "space_suspended" }), "space_suspended");
  assert.equal(failureOf({ failure: "thread_gone" }), "thread_gone");
  assert.equal(failureOf({ failure: "posting_restricted" }), "posting_restricted");
  assert.equal(failureOf({ failure: "quota_exceeded" }), "error");
  assert.equal(failureOf({ failure: null }), "error");
});

test("the sidebar counts all scheduled messages and the failed ones apart", () => {
  const list = [scheduled(), scheduled({ id: "s2", state: "failed", failure: "archived" }), scheduled({ id: "s3" })];
  assert.deepEqual(scheduledCounts(list), { total: 3, failed: 1 });
  assert.deepEqual(scheduledCounts([]), { total: 0, failed: 0 });
});

test("the notice at the composer counts the conversation's messages, replies in its threads included", () => {
  const list = [
    scheduled(),
    scheduled({ id: "s2", threadRootId: "r1" }),
    scheduled({ id: "s3", conversationId: "c2" }),
    scheduled({ id: "s4", state: "failed", failure: "error" }),
  ];
  assert.equal(scheduledIn(list, "c1"), 3);
  assert.equal(scheduledIn(list, "c2"), 1);
  assert.equal(scheduledIn(list, "c3"), 0);
});

test("the response to an action takes its place in the order of the list", () => {
  const list = {
    items: [
      scheduled({ id: "a", sendAt: "2030-03-06T08:00:00Z" }),
      scheduled({ id: "c", sendAt: "2030-03-07T08:00:00Z" }),
    ],
    nextCursor: null,
  };
  const added = withScheduled(list, scheduled({ id: "b", sendAt: "2030-03-06T08:00:00Z" }));
  assert.deepEqual(
    added.items.map((entry) => entry.id),
    ["a", "b", "c"],
  );
  const moved = withScheduled(added, scheduled({ id: "a", sendAt: "2030-03-08T08:00:00Z", etag: '"2"' }));
  assert.deepEqual(
    moved.items.map((entry) => entry.id),
    ["b", "c", "a"],
  );
  assert.equal(moved.items[2].etag, '"2"');
  assert.equal(list.items.length, 2, "the old state stays untouched");
  assert.equal(withScheduled(undefined, scheduled()), undefined);
});

test("a deleted message leaves the list; an unknown one changes nothing", () => {
  const list = { items: [scheduled({ id: "a" }), scheduled({ id: "b" })], nextCursor: null };
  assert.deepEqual(
    withoutScheduled(list, "a").items.map((entry) => entry.id),
    ["b"],
  );
  assert.equal(withoutScheduled(list, "x"), list);
  assert.equal(withoutScheduled(undefined, "a"), undefined);
});

test("a failure is reported once: when the message turns from pending to failed", () => {
  const since = Date.parse("2030-03-05T00:00:00Z");
  const pending = scheduled();
  const failed = scheduled({ state: "failed", failure: "archived", etag: '"2"' });
  assert.deepEqual(newlyFailed([pending], [failed], since), [failed]);
  // The same failure in the next state of the list, even with a changed text, is not new.
  assert.deepEqual(newlyFailed([failed], [{ ...failed, body: "Anders", etag: '"3"' }], since), []);
  assert.deepEqual(newlyFailed([pending], [pending], since), []);
  assert.deepEqual(newlyFailed([failed], [], since), []);
});

test("failing again at a new time is a new failure; one that was created and failed in between is new too", () => {
  const since = Date.parse("2030-03-05T00:00:00Z");
  const first = scheduled({ state: "failed", failure: "error", sendAt: "2030-03-06T08:00:00Z" });
  const again = scheduled({ state: "failed", failure: "error", sendAt: "2030-03-06T09:00:00Z", etag: '"5"' });
  assert.deepEqual(newlyFailed([first], [again], since), [again]);
  const other = scheduled({ id: "s2", state: "failed", failure: "no_access" });
  assert.deepEqual(newlyFailed([first], [first, other], since), [other]);
});

test("without a previous state, only what was due while the tab was open counts", () => {
  const since = Date.parse("2030-03-06T08:00:00Z");
  const before = scheduled({ id: "old", state: "failed", failure: "error", sendAt: "2030-03-06T07:59:59Z" });
  const after = scheduled({ id: "new", state: "failed", failure: "error", sendAt: "2030-03-06T08:00:00Z" });
  const pending = scheduled({ id: "later", sendAt: "2030-03-07T08:00:00Z" });
  assert.deepEqual(newlyFailed(undefined, [before, after, pending], since), [after]);
});

test("the time of a scheduled message reads as part of a sentence", () => {
  const now = new Date(2030, 2, 5, 18, 0);
  const tomorrow = new Date(2030, 2, 6, 9, 0);
  const later = new Date(2030, 2, 11, 9, 0);
  const nextYear = new Date(2031, 0, 2, 9, 0);
  assert.equal(formatDue("de", tomorrow.toISOString(), now), "morgen, 09:00");
  assert.match(formatDue("en", tomorrow.toISOString(), now), /^tomorrow, 9:00\sAM$/);
  assert.equal(formatDue("de", new Date(2030, 2, 4, 9, 0).toISOString(), now), "gestern, 09:00");
  assert.equal(formatDue("de", new Date(2030, 2, 5, 20, 0).toISOString(), now), "heute, 20:00");
  assert.equal(formatDue("de", later.toISOString(), now), "Montag, 11. März, 09:00");
  assert.match(formatDue("en", later.toISOString(), now), /^Monday, March 11, 9:00\sAM$/);
  assert.equal(formatDue("de", nextYear.toISOString(), now), "Donnerstag, 2. Januar 2031, 09:00");
  assert.equal(formatDue("de", "bald", now), "bald");
  assert.equal(formatWeekday("de", later), "Montag");
  assert.equal(formatWeekday("en", later), "Monday");
});
