import assert from "node:assert/strict";
import test from "node:test";
import { hasReacted, withOwnChange, withoutOwnReaction } from "../../src/lib/reactions.ts";

function message(reactions) {
  return { id: "n1", reactions };
}

test("an event about the own reaction says whether one reacted so; one about someone else's says nothing", () => {
  const heard = message([
    { emoji: "👍", count: 2 },
    { emoji: "🎉", count: 1 },
  ]);
  assert.deepEqual(withOwnChange(heard, { emoji: "👍", memberId: "ich", added: true }, "ich").reactions, [
    { emoji: "👍", count: 2, reacted: true },
    { emoji: "🎉", count: 1 },
  ]);
  assert.deepEqual(withOwnChange(heard, { emoji: "👍", memberId: "ich", added: false }, "ich").reactions[0], {
    emoji: "👍",
    count: 2,
    reacted: false,
  });
  assert.equal(withOwnChange(heard, { emoji: "👍", memberId: "ben", added: true }, "ich"), heard);
  assert.equal(withOwnChange(heard, undefined, "ich"), heard);
  assert.equal(withOwnChange(heard, { emoji: "👍", memberId: "ich", added: true }, null), heard);
});

test("removing the own reaction counts down by one; the last one takes the emoji with it", () => {
  const before = message([
    { emoji: "👍", count: 2, reacted: true },
    { emoji: "🎉", count: 1, reacted: true },
    { emoji: "👀", count: 4, reacted: false },
  ]);
  assert.deepEqual(withoutOwnReaction(before, "👍").reactions, [
    { emoji: "👍", count: 1, reacted: false },
    { emoji: "🎉", count: 1, reacted: true },
    { emoji: "👀", count: 4, reacted: false },
  ]);
  assert.deepEqual(
    withoutOwnReaction(before, "🎉").reactions.map((reaction) => reaction.emoji),
    ["👍", "👀"],
  );
});

test("if the event already removed the reaction, the response does not count down again", () => {
  const after = message([{ emoji: "👍", count: 1, reacted: false }]);
  assert.equal(withoutOwnReaction(after, "👍"), after);
  assert.equal(withoutOwnReaction(after, "🎉"), after);
  assert.equal(withoutOwnReaction(message([{ emoji: "👍", count: 1 }]), "👍").reactions.length, 1);
});

test("whether one reacted with an emoji", () => {
  const shown = message([
    { emoji: "👍", count: 2, reacted: true },
    { emoji: "🎉", count: 1 },
  ]);
  assert.equal(hasReacted(shown, "👍"), true);
  assert.equal(hasReacted(shown, "🎉"), false);
  assert.equal(hasReacted(shown, "👀"), false);
});
