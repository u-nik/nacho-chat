import assert from "node:assert/strict";
import test from "node:test";
import { PRESENCE_STALE_MS, PRESENCE_WATCH_INTERVAL_MS } from "../../src/constants/chat.ts";
import { nextStale, presenceKey, withHeard, withoutStale } from "../../src/lib/presence.ts";

const STALE = 150;
const ada = presenceKey("s1", "ada");
const ben = presenceKey("s1", "ben");

test("a member has a separate status per Space", () => {
  assert.notEqual(presenceKey("s1", "ada"), presenceKey("s2", "ada"));
  const state = withHeard({}, "s1", [{ memberId: "ada", status: "online" }], 10);
  assert.deepEqual(state, { [ada]: { status: "online", paused: false, at: 10 } });
  assert.equal(state[presenceKey("s2", "ada")], undefined);
});

test("what the server names applies from now on; whoever it leaves out keeps what applied last", () => {
  const first = withHeard(
    {},
    "s1",
    [
      { memberId: "ada", status: "online" },
      { memberId: "ben", status: "away" },
    ],
    10,
  );
  const second = withHeard(first, "s1", [{ memberId: "ada", status: "offline" }], 70);
  assert.deepEqual(second, {
    [ada]: { status: "offline", paused: false, at: 70 },
    [ben]: { status: "away", paused: false, at: 10 },
  });
  // A response that names nobody changes nothing.
  assert.equal(withHeard(second, "s1", [], 80), second);
});

test("a response that says nothing new extends how long the status applies", () => {
  const first = withHeard({}, "s1", [{ memberId: "ada", status: "online" }], 10);
  const again = withHeard(first, "s1", [{ memberId: "ada", status: "online" }], 70);
  assert.deepEqual(withoutStale(again, 10 + STALE, STALE), again);
  assert.deepEqual(withoutStale(first, 10 + STALE, STALE), {});
});

test("whether the notifications are paused applies until the server says otherwise, not until it leaves it out", () => {
  const paused = withHeard({}, "s1", [{ memberId: "ada", status: "online", notificationsPaused: true }], 10);
  assert.deepEqual(paused[ada], { status: "online", paused: true, at: 10 });
  const silent = withHeard(paused, "s1", [{ memberId: "ada", status: "away" }], 20);
  assert.deepEqual(silent[ada], { status: "away", paused: true, at: 20 });
  const resumed = withHeard(silent, "s1", [{ memberId: "ada", status: "away", notificationsPaused: false }], 30);
  assert.deepEqual(resumed[ada], { status: "away", paused: false, at: 30 });
});

test("whoever the server said nothing about for too long has no status anymore", () => {
  const state = withHeard(
    withHeard({}, "s1", [{ memberId: "ada", status: "online" }], 10),
    "s1",
    [{ memberId: "ben", status: "online" }],
    100,
  );
  assert.equal(withoutStale(state, 10 + STALE - 1, STALE), state, "the same object without a change");
  assert.deepEqual(withoutStale(state, 10 + STALE, STALE), { [ben]: { status: "online", paused: false, at: 100 } });
  assert.deepEqual(withoutStale(state, 100 + STALE, STALE), {});
});

test("the timer is set to the status that expires next", () => {
  assert.equal(nextStale({}, STALE), null);
  const state = withHeard(
    withHeard({}, "s1", [{ memberId: "ada", status: "online" }], 40),
    "s1",
    [{ memberId: "ben", status: "online" }],
    20,
  );
  assert.equal(nextStale(state, STALE), 20 + STALE);
});

test("a status survives two missed responses, not the third", () => {
  assert.ok(PRESENCE_STALE_MS > 2 * PRESENCE_WATCH_INTERVAL_MS);
  assert.ok(PRESENCE_STALE_MS < 3 * PRESENCE_WATCH_INTERVAL_MS);
});
