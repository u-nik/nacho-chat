import assert from "node:assert/strict";
import test from "node:test";
import { BUTTON_VARIANTS, buttonsOutcome, mayChoose } from "../../src/lib/message-buttons.ts";

const ANNA = { id: "m1", kind: "person", name: "Anna", avatarUrl: null, status: "active", guest: false };
const BEN = { id: "m2", kind: "person", name: "Ben", avatarUrl: null, status: "active", guest: false };
const APPROVE = { id: "b1", label: "Approve", style: "primary" };
const DECLINE = { id: "b2", label: "Decline", style: "danger" };

function actions(overrides = {}) {
  return {
    state: "open",
    buttons: [APPROVE, DECLINE],
    choosers: { everyone: true, members: [] },
    choice: null,
    expiresAt: "2030-03-12T12:00:00Z",
    ...overrides,
  };
}

test("everybody in the conversation may choose, or only the members the message names", () => {
  assert.equal(mayChoose(actions(), "m9"), true);
  const named = actions({ choosers: { everyone: false, members: [BEN] } });
  assert.equal(mayChoose(named, "m2"), true);
  assert.equal(mayChoose(named, "m1"), false);
  assert.equal(mayChoose(actions({ choosers: { everyone: false, members: [] } }), "m1"), false);
});

test("what the buttons came to: who chose which, expired, closed", () => {
  assert.deepEqual(buttonsOutcome(actions()), { state: "open" });
  const decided = actions({ state: "decided", choice: { buttonId: "b2", member: ANNA, at: "2030-03-05T12:00:00Z" } });
  assert.deepEqual(buttonsOutcome(decided), { state: "decided", member: ANNA, button: DECLINE });
  // A choice of a button the message no longer names still says who chose.
  const gone = actions({ state: "decided", choice: { buttonId: "b9", member: ANNA, at: "2030-03-05T12:00:00Z" } });
  assert.deepEqual(buttonsOutcome(gone), { state: "decided", member: ANNA, button: null });
  // A decision without its choice takes none any more.
  assert.deepEqual(buttonsOutcome(actions({ state: "decided" })), { state: "closed" });
  assert.deepEqual(buttonsOutcome(actions({ state: "expired" })), { state: "expired" });
  assert.deepEqual(buttonsOutcome(actions({ state: "closed" })), { state: "closed" });
});

test("the three looks are variants of the button the design system has", () => {
  assert.deepEqual(BUTTON_VARIANTS, { plain: "secondary", primary: "primary", danger: "danger" });
});
