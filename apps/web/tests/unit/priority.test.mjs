import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isMarked,
  NO_MARKS,
  sentMarks,
  shownPriority,
  withoutRequest,
  withPriority,
  withRequest,
} from "../../src/lib/priority.ts";

test("a level this client does not know shows as standard", () => {
  assert.equal(shownPriority("important"), "important");
  assert.equal(shownPriority("urgent"), "urgent");
  // A later release may know more of them; a pod of the previous release sends none.
  for (const unknown of ["critical", "standard", "", "toString", null, undefined, 1, {}]) {
    assert.equal(shownPriority(unknown), null);
  }
});

test("urgent asks to be acknowledged, and the person can untick that", () => {
  const urgent = withPriority(NO_MARKS, "urgent", true);
  assert.deepEqual(urgent, { priority: "urgent", acknowledgementRequested: true });
  const unticked = withRequest(urgent, false);
  assert.deepEqual(unticked, { priority: "urgent", acknowledgementRequested: false });
  // The same level again is no new choice.
  assert.equal(withPriority(unticked, "urgent", true), unticked);
  assert.deepEqual(withPriority(unticked, "important", true), {
    priority: "important",
    acknowledgementRequested: false,
  });
});

test("another level takes the request that came with urgent along, and keeps one the person ticked", () => {
  const urgent = withPriority(NO_MARKS, "urgent", true);
  assert.deepEqual(withPriority(urgent, "important", true), { priority: "important", acknowledgementRequested: false });
  assert.deepEqual(withPriority(urgent, null, true), NO_MARKS);
  const asking = withRequest(NO_MARKS, true);
  for (const way of [["important"], ["urgent"], ["urgent", "important"], ["important", "urgent", null]]) {
    const after = way.reduce((marks, level) => withPriority(marks, level, true), asking);
    assert.equal(after.acknowledgementRequested, true, way.join(", "));
    assert.equal(after.priority, way.at(-1));
  }
  // Unticked and ticked again under "Urgent", it is the person's own.
  const again = withRequest(withRequest(urgent, false), true);
  assert.equal(withPriority(again, null, true).acknowledgementRequested, true);
});

test("where nobody could acknowledge the message, urgent asks nobody", () => {
  assert.deepEqual(withPriority(NO_MARKS, "urgent", false), { priority: "urgent", acknowledgementRequested: false });
});

test("a message that deletes itself keeps its priority and asks nobody", () => {
  const urgent = withPriority(NO_MARKS, "urgent", true);
  assert.deepEqual(sentMarks(withoutRequest(urgent)), { priority: "urgent" });
  assert.equal(isMarked(withoutRequest(withRequest(NO_MARKS, true))), false);
  // The same marks stay the same object: nothing renders again for them.
  const important = withPriority(NO_MARKS, "important", true);
  assert.equal(withoutRequest(important), important);
});

test("only what is chosen goes out", () => {
  assert.deepEqual(sentMarks(NO_MARKS), {});
  assert.deepEqual(sentMarks({ priority: "important", acknowledgementRequested: false }), { priority: "important" });
  assert.deepEqual(sentMarks({ priority: null, acknowledgementRequested: true }), { acknowledgementRequested: true });
  // How the request came about is nobody else's business.
  assert.deepEqual(sentMarks(withRequest(NO_MARKS, true)), { acknowledgementRequested: true });
  assert.equal(isMarked(NO_MARKS), false);
  assert.equal(isMarked({ priority: "important", acknowledgementRequested: false }), true);
  assert.equal(isMarked({ priority: null, acknowledgementRequested: true }), true);
});
