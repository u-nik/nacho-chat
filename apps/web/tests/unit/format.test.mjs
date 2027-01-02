import assert from "node:assert/strict";
import test from "node:test";
import {
  atLineStart,
  formatCalendarDay,
  formatClock,
  formatDate,
  formatDateTime,
  formatDay,
  formatPeriod,
  formatRecent,
  formatRecentShort,
  formatTime,
  formatUntil,
} from "../../src/lib/format.ts";
import { memberLabel, nameQuery } from "../../src/lib/members.ts";

test("a date appears in the language of the UI", () => {
  // Noon UTC is the same calendar day in every time zone the tests run in.
  assert.equal(formatDate("de", "2030-03-05T12:00:00Z"), "5. März 2030");
  assert.equal(formatDate("en", "2030-03-05T12:00:00Z"), "March 5, 2030");
});

test("an unreadable value stays visible", () => {
  assert.equal(formatDate("de", "bald"), "bald");
});

test("a period names both days in short, and a single day once", () => {
  const [first, last] = ["2017-02-06T12:00:00Z", "2026-11-27T12:00:00Z"];
  assert.match(formatPeriod("de", first, last), /^06\.02\.2017\s–\s27\.11\.2026$/);
  assert.match(formatPeriod("en", first, last), /^Feb 6, 2017\s–\sNov 27, 2026$/);
  assert.equal(formatPeriod("en", first, first), "Feb 6, 2017");
  assert.equal(formatPeriod("de", "bald", last), `bald – ${last}`);
});

test("a member without a name gets the fallback text", () => {
  assert.equal(memberLabel({ name: "Ada" }, "Gelöschter Account"), "Ada");
  assert.equal(memberLabel({ name: "" }, "Gelöschter Account"), "Gelöschter Account");
});

test("the time of a message is shown short, the full timestamp spelled out", () => {
  // The hour depends on the machine's time zone, the format on the language.
  const local = new Date(2030, 2, 5, 14, 7, 9).toISOString();
  assert.equal(formatTime("de", local), "14:07");
  assert.match(formatTime("en", local), /^2:07\sPM$/);
  assert.match(formatDateTime("de", local), /^Dienstag, 5\. März 2030\D+14:07:09$/);
  assert.match(formatDateTime("en", local), /^Tuesday, March 5, 2030\D+2:07:09\sPM$/);
  assert.equal(formatTime("de", "gleich"), "gleich");
  assert.equal(formatDateTime("de", "gleich"), "gleich");
});

test("the day above the messages calls today and yesterday by name", () => {
  const now = new Date(2030, 2, 5, 9, 0);
  assert.equal(formatDay("de", new Date(2030, 2, 5, 0, 1).toISOString(), now), "Heute");
  assert.equal(formatDay("de", new Date(2030, 2, 4, 23, 59).toISOString(), now), "Gestern");
  assert.equal(formatDay("en", new Date(2030, 2, 5, 8, 0).toISOString(), now), "Today");
  assert.equal(formatDay("en", new Date(2030, 2, 4, 8, 0).toISOString(), now), "Yesterday");
});

test("older days show weekday and date, the year only if it is a different one", () => {
  const now = new Date(2030, 2, 5, 9, 0);
  assert.equal(formatDay("de", new Date(2030, 2, 3, 12, 0).toISOString(), now), "Sonntag, 3. März");
  assert.equal(formatDay("en", new Date(2030, 2, 3, 12, 0).toISOString(), now), "Sunday, March 3");
  assert.equal(formatDay("de", new Date(2029, 11, 31, 12, 0).toISOString(), now), "Montag, 31. Dezember 2029");
  assert.equal(formatDay("de", "neulich", now), "neulich");
});

test("a line that begins with a day begins large, also where the language writes days small", () => {
  const now = new Date(2030, 2, 5, 9, 0);
  const day = formatDay("fr", new Date(2030, 2, 3, 12, 0).toISOString(), now);
  assert.equal(day, "dimanche 3 mars");
  assert.equal(atLineStart("fr", day), "Dimanche 3 mars");
  assert.equal(formatDay("fr", new Date(2030, 2, 4, 12, 0).toISOString(), now), "Hier");
  assert.equal(atLineStart("de", "Sonntag, 3. März"), "Sonntag, 3. März");
  assert.equal(atLineStart("fr", ""), "");
});

test("a day inside a sentence has no weekday, and the year only if it is a different one", () => {
  const now = new Date(2030, 11, 19, 9, 0);
  assert.equal(formatCalendarDay("de", new Date(2030, 11, 2, 12, 0).toISOString(), now), "2. Dezember");
  assert.equal(formatCalendarDay("en", new Date(2030, 11, 2, 12, 0).toISOString(), now), "December 2");
  assert.equal(formatCalendarDay("de", new Date(2029, 11, 2, 12, 0).toISOString(), now), "2. Dezember 2029");
  assert.equal(formatCalendarDay("en", new Date(2029, 11, 2, 12, 0).toISOString(), now), "December 2, 2029");
  assert.equal(formatCalendarDay("de", "neulich", now), "neulich");
});

test("the day is right across a daylight saving change too", () => {
  // Depending on the time zone, the two midnights are 23, 24 or 25 hours apart; it stays one day.
  const now = new Date(2030, 2, 31, 12, 0);
  assert.equal(formatDay("de", new Date(2030, 2, 30, 12, 0).toISOString(), now), "Gestern");
  assert.equal(formatDay("de", new Date(2030, 9, 26, 12, 0).toISOString(), new Date(2030, 9, 27, 12, 0)), "Gestern");
});

test("what happened today shows only the time, anything older also the day", () => {
  const now = new Date(2030, 2, 5, 18, 0);
  const today = new Date(2030, 2, 5, 9, 30).toISOString();
  const earlier = new Date(2030, 1, 20, 9, 30).toISOString();
  const lastYear = new Date(2029, 10, 3, 9, 30).toISOString();
  assert.equal(formatRecent("de", today, now), formatTime("de", today));
  assert.equal(formatRecent("de", earlier, now), `20. Feb., ${formatTime("de", earlier)}`);
  assert.equal(formatRecent("en", earlier, now), `Feb 20, ${formatTime("en", earlier)}`);
  // The year is only included if it is not the current one.
  assert.equal(formatRecent("de", lastYear, now), `3. Nov. 2029, ${formatTime("de", lastYear)}`);
  assert.equal(formatRecent("de", "bald", now), "bald");
});

test("in short, when something last happened is either the time or the day", () => {
  const now = new Date(2030, 2, 5, 18, 0);
  const today = new Date(2030, 2, 5, 9, 30).toISOString();
  const earlier = new Date(2030, 1, 20, 14, 5).toISOString();
  const lastYear = new Date(2029, 10, 3, 8, 0).toISOString();
  assert.equal(formatRecentShort("de", today, now), formatTime("de", today));
  assert.equal(formatRecentShort("en", earlier, now), "Feb 20");
  assert.equal(formatRecentShort("de", lastYear, now), "3. Nov. 2029");
  assert.equal(formatRecentShort("de", "bald", now), "bald");
});

test("until when something lasts: today only the time, tomorrow in words, later with the date", () => {
  const now = new Date(2030, 2, 5, 18, 0);
  const today = new Date(2030, 2, 5, 19, 30).toISOString();
  const tomorrow = new Date(2030, 2, 6, 9, 0).toISOString();
  const later = new Date(2030, 2, 11, 9, 0).toISOString();
  assert.equal(formatUntil("de", today, now), formatTime("de", today));
  assert.equal(formatUntil("de", tomorrow, now), `morgen, ${formatTime("de", tomorrow)}`);
  assert.equal(formatUntil("en", later, now), `Monday, March 11, ${formatTime("en", later)}`);
  assert.equal(formatUntil("de", "bald", now), "bald");
});

test("a time of day reads as the language writes it", () => {
  assert.equal(formatClock("de", "09:00"), "09:00");
  assert.match(formatClock("en", "09:00"), /^9:00\sAM$/u);
  assert.equal(formatClock("de", ""), "");
});

test("a member search sends at most as many characters as a name can have", () => {
  assert.equal(nameQuery("  Ben "), "Ben");
  assert.equal(nameQuery("a".repeat(200)), "a".repeat(80));
  // Counted in characters as on the server, not in UTF-16 units.
  assert.equal(nameQuery("🌮".repeat(100)), "🌮".repeat(80));
});
