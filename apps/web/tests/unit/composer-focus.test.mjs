import assert from "node:assert/strict";
import test from "node:test";
import { grantComposerFocus, registerComposer, requestComposerFocus } from "../../src/lib/composer-focus.ts";

// A composer that counts how often it was asked to take focus; `free` says whether it gets it.
function field(free = () => true) {
  const calls = { count: 0 };
  return {
    calls,
    focus: () => {
      calls.count += 1;
      return free();
    },
  };
}

test("the composer of the conversation switched to takes focus once, as soon as it is mounted", () => {
  requestComposerFocus("c1", 1000);
  const other = field();
  const leaveOther = registerComposer("c2", other.focus, 1100);
  assert.equal(other.calls.count, 0, "another conversation is not meant");
  leaveOther();

  const wanted = field();
  const leave = registerComposer("c1", wanted.focus, 1200);
  assert.equal(wanted.calls.count, 1);
  assert.equal(grantComposerFocus(1300), false, "the request applies once");
  assert.equal(wanted.calls.count, 1);
  leave();
});

test("if the composer is already mounted, the request is fulfilled on the next attempt", () => {
  const shown = field();
  const leave = registerComposer("c1", shown.focus, 1000);
  assert.equal(shown.calls.count, 0, "without a request the field does not take focus");
  requestComposerFocus("c1", 1100);
  assert.equal(grantComposerFocus(1200), true);
  assert.equal(shown.calls.count, 1);
  leave();
});

test("if a dialog traps the focus, the request stays until it closes", () => {
  let trapped = true;
  const input = field(() => !trapped);
  requestComposerFocus("c1", 1000);
  const leave = registerComposer("c1", input.focus, 1100);
  assert.equal(input.calls.count, 1, "the attempt fails because of the dialog");
  trapped = false;
  assert.equal(grantComposerFocus(1200), true);
  assert.equal(grantComposerFocus(1300), false);
  assert.equal(input.calls.count, 2);
  leave();
});

test("whoever switches to a Space keeps writing in the conversation it opens in", () => {
  const old = field();
  const leaveOld = registerComposer("c1", old.focus, 1000);
  requestComposerFocus(null, 1100);
  assert.equal(grantComposerFocus(1200), false, "the field that is still mounted is not meant");
  assert.equal(old.calls.count, 0);
  leaveOld();
  const next = field();
  const leave = registerComposer("c7", next.focus, 1300);
  assert.equal(next.calls.count, 1);
  assert.equal(grantComposerFocus(1400), false, "the request applies once");
  leave();
});

test("if the composer does not appear soon, the request lapses", () => {
  requestComposerFocus("c1", 1000);
  const late = field();
  const leave = registerComposer("c1", late.focus, 6000);
  assert.equal(late.calls.count, 0);
  assert.equal(grantComposerFocus(6001), false);
  leave();
});

test("the last request applies, and an unregistered field gets nothing more", () => {
  requestComposerFocus("c1", 1000);
  requestComposerFocus("c2", 1001);
  const first = field();
  const leaveFirst = registerComposer("c1", first.focus, 1002);
  assert.equal(first.calls.count, 0);
  leaveFirst();

  const second = field();
  const leaveSecond = registerComposer("c2", second.focus, 1003);
  assert.equal(second.calls.count, 1);
  leaveSecond();
  requestComposerFocus("c2", 1004);
  assert.equal(grantComposerFocus(1005), false);
  assert.equal(second.calls.count, 1);
  // The open request must not affect the next test.
  assert.equal(grantComposerFocus(9999), false);
});

test("whoever goes on with a draft in a thread writes there, not in the conversation next to it", () => {
  requestComposerFocus("c1:n1", 1000);
  const conversation = field();
  const leaveConversation = registerComposer("c1", conversation.focus, 1001);
  assert.equal(conversation.calls.count, 0);
  const thread = field();
  const leaveThread = registerComposer("c1:n1", thread.focus, 1002);
  assert.equal(thread.calls.count, 1);

  // Another Space opens with a conversation, not with a thread.
  requestComposerFocus(null, 2000);
  assert.equal(grantComposerFocus(2001), false);
  const other = field();
  const leaveOther = registerComposer("c5:n5", other.focus, 2002);
  assert.equal(other.calls.count, 0);
  const next = field();
  const leaveNext = registerComposer("c5", next.focus, 2003);
  assert.equal(next.calls.count, 1);
  for (const leave of [leaveConversation, leaveThread, leaveOther, leaveNext]) {
    leave();
  }
});
