import assert from "node:assert/strict";
import test from "node:test";
import { LIVE_MS } from "../../src/constants/chat.ts";
import { isLive } from "../../src/lib/live-messages.ts";
import { nextPop, popKey } from "../../src/lib/pop.ts";

test("a message counts as just arrived only for a moment after its event", () => {
  assert.equal(isLive(1_000, 1_000), true);
  assert.equal(isLive(1_000, 1_000 + LIVE_MS - 1), true);
  assert.equal(isLive(1_000, 1_000 + LIVE_MS), false);
  // What loading or scrolling brings never arrived live.
  assert.equal(isLive(undefined, 1_000), false);
});

test("a counter pops on a change, not at its first value and not while its data loads", () => {
  let seen = { shown: "0", active: false, pops: 0, popping: false };
  seen = nextPop(seen, "3", true);
  assert.equal(popKey(seen), 0);
  seen = nextPop(seen, "3", true);
  assert.equal(popKey(seen), 0);
  seen = nextPop(seen, "4", true);
  assert.equal(popKey(seen), 1);
  seen = nextPop(seen, "0", true);
  assert.equal(popKey(seen), 2);
  // The same value again changes nothing, not even the object.
  assert.equal(nextPop(seen, "0", true), seen);
});

test("a counter whose data is there from the start pops at its first change", () => {
  const seen = nextPop({ shown: "2", active: true, pops: 0, popping: false }, "3", true);
  assert.equal(popKey(seen), 1);
});

test("a change while the counter is not active does not pop, and the counter that appears with it does not either", () => {
  let seen = nextPop({ shown: "0", active: true, pops: 0, popping: false }, "1", true);
  assert.equal(popKey(seen), 1);
  // The open conversation: its own messages count until the read state comes back.
  seen = nextPop(seen, "0", false);
  seen = nextPop(seen, "1", false);
  assert.equal(popKey(seen), 0);
  // Active again, it pops at its next change, not at becoming active.
  seen = nextPop(seen, "1", true);
  assert.equal(popKey(seen), 0);
  seen = nextPop(seen, "2", true);
  assert.equal(popKey(seen), 2);
});
