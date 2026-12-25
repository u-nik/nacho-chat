import assert from "node:assert/strict";
import test from "node:test";
import { isTimeOfDay, sameZone, timeZoneOptions, withWeekday } from "../../src/lib/wallclock.ts";

test("UTC leads the choice of a time zone, and the one that is set is always in it", () => {
  assert.deepEqual(timeZoneOptions(["Europe/Berlin", "America/New_York", "UTC", "weird"], "Asia/Tokyo"), [
    "UTC",
    "America/New_York",
    "Asia/Tokyo",
    "Europe/Berlin",
  ]);
});

test("the weekdays stay each once and Monday first, as the server keeps them", () => {
  assert.deepEqual(withWeekday(["friday"], "monday", true), ["monday", "friday"]);
  assert.deepEqual(withWeekday(["monday", "friday"], "friday", false), ["monday"]);
  assert.deepEqual(withWeekday(["monday"], "monday", true), ["monday"]);
});

test("a time field that was emptied or half filled holds no time", () => {
  for (const time of ["00:00", "09:30", "23:59"]) {
    assert.equal(isTimeOfDay(time), true, time);
  }
  for (const time of ["", "9:30", "24:00", "09:60", "09:30:00"]) {
    assert.equal(isTimeOfDay(time), false, time);
  }
});

test("two names of one time zone are the same zone; two zones with the same clocks are not", () => {
  assert.equal(sameZone("Europe/Berlin", "Europe/Berlin"), true);
  assert.equal(sameZone("Asia/Kolkata", "Asia/Calcutta"), true);
  assert.equal(sameZone("Europe/Berlin", "Europe/Paris"), false);
  assert.equal(sameZone("Mars/Olympus", "Europe/Paris"), false, "the browser does not know it");
});
