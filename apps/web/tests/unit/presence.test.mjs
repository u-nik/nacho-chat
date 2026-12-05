import assert from "node:assert/strict";
import test from "node:test";
import { PRESENCE_STALE_MS, PRESENCE_WATCH_INTERVAL_MS } from "../../src/constants/chat.ts";
import { nextStale, presenceKey, withHeard, withoutStale } from "../../src/lib/presence.ts";

const STALE = 150;
const ada = presenceKey("s1", "ada");
const ben = presenceKey("s1", "ben");

test("ein Mitglied hat je Space einen eigenen Status", () => {
  assert.notEqual(presenceKey("s1", "ada"), presenceKey("s2", "ada"));
  const state = withHeard({}, "s1", [{ memberId: "ada", status: "online" }], 10);
  assert.deepEqual(state, { [ada]: { status: "online", at: 10 } });
  assert.equal(state[presenceKey("s2", "ada")], undefined);
});

test("was der Server nennt, gilt ab jetzt; wen er auslässt, der behält, was zuletzt galt", () => {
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
  assert.deepEqual(second, { [ada]: { status: "offline", at: 70 }, [ben]: { status: "away", at: 10 } });
  // Eine Antwort, die niemanden nennt, ändert nichts.
  assert.equal(withHeard(second, "s1", [], 80), second);
});

test("eine Antwort, die nichts Neues sagt, verlängert, wie lange der Status gilt", () => {
  const first = withHeard({}, "s1", [{ memberId: "ada", status: "online" }], 10);
  const again = withHeard(first, "s1", [{ memberId: "ada", status: "online" }], 70);
  assert.deepEqual(withoutStale(again, 10 + STALE, STALE), again);
  assert.deepEqual(withoutStale(first, 10 + STALE, STALE), {});
});

test("über wen der Server zu lange nichts sagte, hat keinen Status mehr", () => {
  const state = withHeard(
    withHeard({}, "s1", [{ memberId: "ada", status: "online" }], 10),
    "s1",
    [{ memberId: "ben", status: "online" }],
    100,
  );
  assert.equal(withoutStale(state, 10 + STALE - 1, STALE), state, "ohne Änderung dasselbe Objekt");
  assert.deepEqual(withoutStale(state, 10 + STALE, STALE), { [ben]: { status: "online", at: 100 } });
  assert.deepEqual(withoutStale(state, 100 + STALE, STALE), {});
});

test("der Wecker steht auf dem Status, der als nächster verfällt", () => {
  assert.equal(nextStale({}, STALE), null);
  const state = withHeard(
    withHeard({}, "s1", [{ memberId: "ada", status: "online" }], 40),
    "s1",
    [{ memberId: "ben", status: "online" }],
    20,
  );
  assert.equal(nextStale(state, STALE), 20 + STALE);
});

test("ein Status übersteht zwei ausgebliebene Antworten, die dritte nicht", () => {
  assert.ok(PRESENCE_STALE_MS > 2 * PRESENCE_WATCH_INTERVAL_MS);
  assert.ok(PRESENCE_STALE_MS < 3 * PRESENCE_WATCH_INTERVAL_MS);
});
