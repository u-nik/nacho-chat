import assert from "node:assert/strict";
import test from "node:test";
import {
  nextExpiry,
  typingKey,
  typingNotice,
  withoutExpired,
  withoutTypist,
  withTypist,
} from "../../src/lib/typing.ts";

const ada = (until) => ({ memberId: "ada", name: "Ada", until });
const ben = (until) => ({ memberId: "ben", name: "Ben", until });

test("the place of a typing indicator is the conversation or a thread in it", () => {
  assert.equal(typingKey("c1", null), "c1");
  assert.notEqual(typingKey("c1", "n1"), typingKey("c1", null));
  assert.notEqual(typingKey("c1", "n1"), typingKey("c1", "n2"));
});

test("whoever keeps typing is listed once, with the later deadline and in their place", () => {
  const once = withTypist({}, "c1", ada(5));
  const twice = withTypist(withTypist(once, "c1", ben(6)), "c1", ada(9));
  assert.deepEqual(twice, { c1: [ada(9), ben(6)] });
  // Whoever stops and starts again goes to the back of the line.
  assert.deepEqual(withTypist(withoutTypist(twice, "c1", "ada"), "c1", ada(12)), { c1: [ben(6), ada(12)] });
});

test("whoever stops or sends disappears; the last one takes the place with them", () => {
  const both = withTypist(withTypist({}, "c1", ada(5)), "c1", ben(6));
  assert.deepEqual(withoutTypist(both, "c1", "ada"), { c1: [ben(6)] });
  assert.deepEqual(withoutTypist(withoutTypist(both, "c1", "ada"), "c1", "ben"), {});
  assert.equal(withoutTypist(both, "c1", "cy"), both, "without a change it stays the same object");
  assert.equal(withoutTypist(both, "c2", "ada"), both);
});

test("what has expired is dropped, and the timer is set to the next deadline", () => {
  const state = withTypist(withTypist(withTypist({}, "c1", ada(5)), "c1", ben(8)), "c2", ada(6));
  assert.equal(nextExpiry(state), 5);
  const later = withoutExpired(state, 6);
  assert.deepEqual(later, { c1: [ben(8)] });
  assert.equal(nextExpiry(later), 8);
  assert.equal(withoutExpired(later, 7), later, "without a change it stays the same object");
  assert.equal(nextExpiry(withoutExpired(later, 8)), null);
});

test("the indicator names up to three others, never oneself", () => {
  const typists = [ada(1), ben(1), { memberId: "cy", name: "Cy", until: 1 }, { memberId: "di", name: "Di", until: 1 }];
  assert.equal(typingNotice(undefined, "ada"), null);
  assert.equal(typingNotice([ada(1)], "ada"), null);
  assert.deepEqual(typingNotice(typists.slice(0, 2), "ada"), { kind: "named", names: ["Ben"] });
  assert.deepEqual(typingNotice(typists, "ada"), { kind: "named", names: ["Ben", "Cy", "Di"] });
  assert.deepEqual(typingNotice(typists, "eve"), { kind: "several" });
});
