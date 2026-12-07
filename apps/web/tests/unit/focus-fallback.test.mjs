import assert from "node:assert/strict";
import test from "node:test";
import { fallbackStep, focusSpot } from "../../src/lib/focus.ts";

test("without an expectation the focus never moves", () => {
  assert.deepEqual(fallbackStep(false, false, false, true), { focus: false, expecting: false });
});

test("if the notice disappears during the attempt, the focus goes to the remaining element at once and the expectation lasts until the end", () => {
  // The first fetch had failed: with the new one the notice and its button are gone.
  assert.deepEqual(fallbackStep(true, false, true, true), { focus: true, expecting: true });
  // It succeeds; the focus is already on the element.
  assert.deepEqual(fallbackStep(true, false, false, false), { focus: false, expecting: false });
});

test("if the notice stays and the attempt fails again, focus stays on the button and the expectation lapses", () => {
  // More pages: the notice stays during the attempt.
  assert.deepEqual(fallbackStep(true, true, true, false), { focus: false, expecting: true });
  // It fails again.
  assert.deepEqual(fallbackStep(true, true, false, false), { focus: false, expecting: false });
  // Later the notice disappears because of something else: the focus stays where it is.
  assert.deepEqual(fallbackStep(false, false, false, true), { focus: false, expecting: false });
});

test("if the attempt succeeds only at the end, the focus then goes to the remaining element", () => {
  assert.deepEqual(fallbackStep(true, true, true, false), { focus: false, expecting: true });
  assert.deepEqual(fallbackStep(true, false, false, true), { focus: true, expecting: false });
});

test("if the person moved the focus elsewhere themselves, it stays there", () => {
  assert.deepEqual(fallbackStep(true, false, false, false), { focus: false, expecting: false });
});

const REVOKE = "BUTTON|Zurückziehen";
const RESEND = "BUTTON|Erneut senden";

test("if a row disappears, the focus goes to the same button of the next row, at the end to that of the last", () => {
  // The first of three invitations is revoked; its "Zurückziehen" had the focus.
  const lost = { signature: REVOKE, occurrence: 0, index: 1 };
  assert.equal(focusSpot(lost, [RESEND, REVOKE, RESEND, REVOKE]), 1);
  // The last of two is gone.
  assert.equal(focusSpot({ signature: REVOKE, occurrence: 1, index: 3 }, [RESEND, REVOKE]), 1);
});

test("rows of different kinds: the focus looks for the same button, not the same index", () => {
  // A link has only "Zurückziehen", an email invitation also "Erneut senden".
  assert.equal(focusSpot({ signature: REVOKE, occurrence: 0, index: 0 }, [RESEND, REVOKE]), 1);
});

test("if there is no button of this kind left, the focus goes to the same index", () => {
  // "Erneut versuchen" is gone, the list is shown.
  assert.equal(
    focusSpot({ signature: "BUTTON|Erneut versuchen", occurrence: 0, index: 0 }, ["A|Thread", "A|Thread"]),
    0,
  );
  assert.equal(focusSpot({ signature: "BUTTON|Mehr laden", occurrence: 0, index: 5 }, ["A|Thread", "A|Thread"]), 1);
});

test("if nothing is left, there is no spot", () => {
  assert.equal(focusSpot({ signature: REVOKE, occurrence: 0, index: 0 }, []), null);
});
