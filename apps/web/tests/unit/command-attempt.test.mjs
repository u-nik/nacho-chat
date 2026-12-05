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

test("derselbe Text nach einem Fehlschlag geht unter derselben Kennung noch einmal hinaus", () => {
  const newId = ids();
  const first = nextAttempt(null, "/topic Neu", newId);
  assert.deepEqual(first, { text: "/topic Neu", clientId: "id-1" });
  assert.equal(nextAttempt(first, "/topic Neu", newId), first);
  assert.equal(newId(), "id-2", "für die Wiederholung wurde keine Kennung verbraucht");
});

test("ein anderer Text ist ein neuer Command", () => {
  const newId = ids();
  const first = nextAttempt(null, "/topic Neu", newId);
  assert.deepEqual(nextAttempt(first, "/topic Neuer", newId), { text: "/topic Neuer", clientId: "id-2" });
});

test("nach einem Erfolg oder einer Änderung im Feld ist auch derselbe Text ein neuer Command", () => {
  const newId = ids();
  nextAttempt(null, "/away", newId);
  // Der Aufrufer vergisst den Versuch (null), sobald er gelang oder die Person weiterschrieb.
  assert.deepEqual(nextAttempt(null, "/away", newId), { text: "/away", clientId: "id-2" });
});
