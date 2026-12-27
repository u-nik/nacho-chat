import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { formatClock, mediaHint, nextRate, seekByKey, shownDuration, withPlayingRow } from "../../src/lib/media.ts";

test("the server hears about a file only what it takes", () => {
  assert.deepEqual(mediaHint(4.2, 1280, 720), { durationMs: 4200, width: 1280, height: 720 });
  assert.deepEqual(mediaHint(4.2, 0, 0), { durationMs: 4200 });
  assert.deepEqual(mediaHint(Number.POSITIVE_INFINITY, 640, 480), { width: 640, height: 480 });
  assert.deepEqual(mediaHint(1, LIMITS.mediaSide + 1, 480), { durationMs: 1000 });
  assert.equal(mediaHint(Number.NaN, 0, 0), null);
  assert.equal(mediaHint(LIMITS.mediaDurationMs / 1000 + 1, 0, 0), null);
  assert.equal(mediaHint(0, 0, 0), null);
});

test("a length reads like a clock", () => {
  assert.deepEqual([0, 7.9, 65, 750, 3723, -1, Number.NaN, Number.POSITIVE_INFINITY].map(formatClock), [
    "0:00",
    "0:07",
    "1:05",
    "12:30",
    "1:02:03",
    "0:00",
    "0:00",
    "0:00",
  ]);
});

test("the length comes from the file, and until it is read from whoever uploaded it", () => {
  assert.equal(shownDuration(0, 4200), 4.2);
  assert.equal(shownDuration(4.25, 4200), 4.25);
  assert.equal(shownDuration(Number.POSITIVE_INFINITY, 4200), 4.2);
  assert.equal(shownDuration(Number.NaN, null), 0);
});

test("the speed goes around", () => {
  assert.deepEqual([1, 1.5, 2, 3].map(nextRate), [1.5, 2, 1, 1]);
});

test("the arrow keys move by five seconds, in a short clip by one, and stop at both ends", () => {
  assert.equal(seekByKey("ArrowRight", 10, 60), 15);
  assert.equal(seekByKey("ArrowLeft", 10, 60), 5);
  assert.equal(seekByKey("ArrowUp", 58, 60), 60);
  assert.equal(seekByKey("ArrowDown", 2, 60), 0);
  assert.equal(seekByKey("ArrowRight", 3, 12), 4);
  assert.equal(seekByKey("Home", 3, 12), null);
  assert.equal(seekByKey("Tab", 3, 12), null);
});

test("the row that plays stays on the page, wherever the view is", () => {
  assert.deepEqual(withPlayingRow([4, 5, 6], -1), [4, 5, 6]);
  assert.deepEqual(withPlayingRow([4, 5, 6], 5), [4, 5, 6]);
  assert.deepEqual(withPlayingRow([4, 5, 6], 1), [1, 4, 5, 6]);
  assert.deepEqual(withPlayingRow([4, 5, 6], 9), [4, 5, 6, 9]);
});
