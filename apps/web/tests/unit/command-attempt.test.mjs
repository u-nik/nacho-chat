import assert from "node:assert/strict";
import test from "node:test";
import { nextAttempt } from "../../src/lib/command-attempt.ts";

function ids() {
  let count = 0;
  return () => {
    count += 1;
    return `id-${count}`;
  };
}

test("the same text after a failure goes out again under the same ID", () => {
  const newId = ids();
  const first = nextAttempt(null, "/topic Neu", newId);
  assert.deepEqual(first, { text: "/topic Neu", clientId: "id-1" });
  assert.equal(nextAttempt(first, "/topic Neu", newId), first);
  assert.equal(newId(), "id-2", "the retry used up no ID");
});

test("a different text is a new command", () => {
  const newId = ids();
  const first = nextAttempt(null, "/topic Neu", newId);
  assert.deepEqual(nextAttempt(first, "/topic Neuer", newId), { text: "/topic Neuer", clientId: "id-2" });
});

test("after a success or a change in the field even the same text is a new command", () => {
  const newId = ids();
  nextAttempt(null, "/away", newId);
  // The caller forgets the attempt (null) as soon as it succeeded or the person kept typing.
  assert.deepEqual(nextAttempt(null, "/away", newId), { text: "/away", clientId: "id-2" });
});
