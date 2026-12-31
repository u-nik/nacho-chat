import assert from "node:assert/strict";
import test from "node:test";
import {
  answeredAcknowledgement,
  isBeforeEdit,
  undoLeft,
  withOwnAcknowledgement,
} from "../../src/lib/acknowledgements.ts";
import { newerMessage } from "../../src/lib/messages.ts";

const AT = "2030-03-05T12:00:00Z";

function message(revision, more = {}) {
  const author = { id: "m1", name: "Ada" };
  return { id: "n1", revision, author, editedAt: null, deletedAt: null, reactions: [], ...more };
}

test("an event brings the number, and what the person has done stays as they know it", () => {
  const own = { count: 1, acknowledged: true, acknowledgedAt: AT };
  const known = message(1, { priority: "urgent", acknowledgement: own });
  const heard = message(2, { priority: "urgent", acknowledgement: { count: 2 } });
  assert.deepEqual(newerMessage(known, heard).acknowledgement, { ...own, count: 2 });
  // A response says it itself.
  const answered = message(2, { priority: "urgent", acknowledgement: { count: 1, acknowledged: false } });
  assert.deepEqual(newerMessage(known, answered).acknowledgement, { count: 1, acknowledged: false });
});

test("a copy without priority and request comes from the previous release: both never change", () => {
  const known = message(1, { priority: "important", acknowledgement: { count: 3, acknowledged: false } });
  for (const missing of [{}, { priority: null, acknowledgement: null }]) {
    const next = newerMessage(known, message(2, missing));
    assert.equal(next.priority, "important");
    assert.deepEqual(next.acknowledgement, { count: 3, acknowledged: false });
  }
  const plain = message(2);
  assert.equal(newerMessage(message(1), plain), plain, "nothing to keep");
  const learned = message(2, { priority: "urgent", acknowledgement: { count: 0 } });
  assert.equal(newerMessage(message(1), learned), learned);
});

test("a deleted message has neither", () => {
  const known = message(1, { priority: "urgent", acknowledgement: { count: 3, acknowledged: true } });
  const deleted = newerMessage(known, message(2, { deletedAt: AT, priority: null, acknowledgement: null }));
  assert.equal(deleted.priority, null);
  assert.equal(deleted.acknowledgement, null);
});

test("an event about the own acknowledgement says whether one has given it; one about someone else's says nothing", () => {
  const heard = message(2, { acknowledgement: { count: 2 } });
  const given = { memberId: "ich", added: true, acknowledgedAt: AT };
  assert.deepEqual(withOwnAcknowledgement(heard, given, "ich").acknowledgement, {
    count: 2,
    acknowledged: true,
    acknowledgedAt: AT,
  });
  assert.deepEqual(withOwnAcknowledgement(heard, { memberId: "ich", added: false }, "ich").acknowledgement, {
    count: 2,
    acknowledged: false,
  });
  assert.equal(withOwnAcknowledgement(heard, { ...given, memberId: "ben" }, "ich"), heard);
  assert.equal(withOwnAcknowledgement(heard, given, null), heard);
  assert.equal(withOwnAcknowledgement(heard, undefined, "ich"), heard);
  const plain = message(2, { acknowledgement: null });
  assert.equal(withOwnAcknowledgement(plain, given, "ich"), plain);
});

test("the answer to a click says what the person did, also if somebody else's was faster, and leaves the number", () => {
  const given = { count: 1, acknowledged: true, acknowledgedAt: AT };
  // Ben's own is revision 5; Anna's, revision 6, came first and does not say what Ben did.
  const overtaken = newerMessage(
    message(4, { acknowledgement: { count: 0, acknowledged: false } }),
    message(6, { acknowledgement: { count: 2 } }),
  );
  const shown = newerMessage(overtaken, message(5, { acknowledgement: given }));
  assert.deepEqual(shown.acknowledgement, { count: 2, acknowledged: false });
  const after = answeredAcknowledgement(shown, given);
  assert.deepEqual(after.acknowledgement, { ...given, count: 2 });
  assert.equal(answeredAcknowledgement(after, given), after);
  // Taken back: the event for it brings the number.
  const without = answeredAcknowledgement(after, { acknowledged: false });
  assert.deepEqual(without.acknowledgement, { count: 2, acknowledged: false });
  const plain = message(1, { acknowledgement: null });
  assert.equal(answeredAcknowledgement(plain, given), plain);
});

test("an acknowledgement can be taken back for some minutes", () => {
  const minute = 60_000;
  const at = (minutes) => new Date(Date.parse(AT) + minutes * minute);
  assert.equal(undoLeft(AT, at(0), 5), 5 * minute);
  assert.equal(undoLeft(AT, at(2), 5), 3 * minute);
  assert.equal(undoLeft(AT, at(5), 5), 0);
  assert.equal(undoLeft(AT, at(60), 5), 0);
  assert.equal(undoLeft(AT, at(-60), 5), 5 * minute, "a device whose clock is behind");
  assert.equal(undoLeft(undefined, at(60), 5), 5 * minute, "without a time the server decides");
});

test("whoever acknowledged before the last edit confirmed another text", () => {
  assert.equal(isBeforeEdit(AT, "2030-03-05T12:00:01Z"), true);
  assert.equal(isBeforeEdit(AT, "2030-03-05T11:59:59Z"), false);
  assert.equal(isBeforeEdit(AT, null), false);
});
