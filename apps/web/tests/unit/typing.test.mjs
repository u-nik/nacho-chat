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

test("der Ort einer Tipp-Anzeige ist die Konversation oder ein Thread darin", () => {
  assert.equal(typingKey("c1", null), "c1");
  assert.notEqual(typingKey("c1", "n1"), typingKey("c1", null));
  assert.notEqual(typingKey("c1", "n1"), typingKey("c1", "n2"));
});

test("wer weitertippt, steht einmal da, mit der späteren Frist und an seinem Platz", () => {
  const once = withTypist({}, "c1", ada(5));
  const twice = withTypist(withTypist(once, "c1", ben(6)), "c1", ada(9));
  assert.deepEqual(twice, { c1: [ada(9), ben(6)] });
  // Wer aufhört und wieder beginnt, reiht sich hinten ein.
  assert.deepEqual(withTypist(withoutTypist(twice, "c1", "ada"), "c1", ada(12)), { c1: [ben(6), ada(12)] });
});

test("wer aufhört oder sendet, verschwindet; der letzte nimmt den Ort mit", () => {
  const both = withTypist(withTypist({}, "c1", ada(5)), "c1", ben(6));
  assert.deepEqual(withoutTypist(both, "c1", "ada"), { c1: [ben(6)] });
  assert.deepEqual(withoutTypist(withoutTypist(both, "c1", "ada"), "c1", "ben"), {});
  assert.equal(withoutTypist(both, "c1", "cy"), both, "ohne Änderung bleibt es dasselbe Objekt");
  assert.equal(withoutTypist(both, "c2", "ada"), both);
});

test("was abgelaufen ist, fällt weg, und der Wecker steht auf der nächsten Frist", () => {
  const state = withTypist(withTypist(withTypist({}, "c1", ada(5)), "c1", ben(8)), "c2", ada(6));
  assert.equal(nextExpiry(state), 5);
  const later = withoutExpired(state, 6);
  assert.deepEqual(later, { c1: [ben(8)] });
  assert.equal(nextExpiry(later), 8);
  assert.equal(withoutExpired(later, 7), later, "ohne Änderung bleibt es dasselbe Objekt");
  assert.equal(nextExpiry(withoutExpired(later, 8)), null);
});

test("die Anzeige nennt bis zu drei andere beim Namen, sich selbst nie", () => {
  const typists = [ada(1), ben(1), { memberId: "cy", name: "Cy", until: 1 }, { memberId: "di", name: "Di", until: 1 }];
  assert.equal(typingNotice(undefined, "ada"), null);
  assert.equal(typingNotice([ada(1)], "ada"), null);
  assert.deepEqual(typingNotice(typists.slice(0, 2), "ada"), { kind: "named", names: ["Ben"] });
  assert.deepEqual(typingNotice(typists, "ada"), { kind: "named", names: ["Ben", "Cy", "Di"] });
  assert.deepEqual(typingNotice(typists, "eve"), { kind: "several" });
});
