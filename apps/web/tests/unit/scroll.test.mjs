import assert from "node:assert/strict";
import test from "node:test";
import { movedUp, stillPinned } from "../../src/lib/scroll.ts";

const VIEW = { top: 1000, height: 491 };

test("a view that gets higher at the end of its content has not moved up", () => {
  assert.equal(movedUp(VIEW, { top: 959, height: 532 }), false);
  // The browser rounds the position.
  assert.equal(movedUp(VIEW, { top: 958.5, height: 532 }), false);
});

test("a view that gets lower has not moved up", () => {
  assert.equal(movedUp(VIEW, { top: 1000, height: 450 }), false);
});

test("a view that follows a message has not moved up", () => {
  assert.equal(movedUp(VIEW, VIEW), false);
  assert.equal(movedUp(VIEW, { top: 1104, height: 491 }), false);
});

test("a person who scrolls back moves the view up, also while its height changes", () => {
  assert.equal(movedUp(VIEW, { top: 940, height: 491 }), true);
  assert.equal(movedUp(VIEW, { top: 900, height: 532 }), true);
  assert.equal(movedUp(VIEW, { top: 940, height: 450 }), true);
});

const scroller = (scrollTop, clientHeight, scrollHeight) => ({ scrollTop, clientHeight, scrollHeight });

test("a pinned view stays pinned with messages below it that it has not reached yet", () => {
  assert.deepEqual(stillPinned(VIEW, scroller(1000, 491, 1700)), VIEW);
  assert.deepEqual(stillPinned(VIEW, scroller(959, 532, 1700)), { top: 959, height: 532 });
});

test("a view that was moved up is pinned only as long as it is still at the end", () => {
  assert.equal(stillPinned(VIEW, scroller(900, 491, 1491)), null);
  assert.deepEqual(stillPinned(VIEW, scroller(960, 491, 1491)), { top: 960, height: 491 });
});

test("a view that was not pinned becomes it only at the end", () => {
  assert.equal(stillPinned(null, scroller(1000, 491, 1700)), null);
  assert.deepEqual(stillPinned(null, scroller(1000, 491, 1500)), VIEW);
});

test("small steps up add up", () => {
  let stand = VIEW;
  for (let top = 999; top >= 997 && stand !== null; top -= 1) {
    stand = stillPinned(stand, scroller(top, 491, 1700));
  }
  assert.equal(stand, null);
});
