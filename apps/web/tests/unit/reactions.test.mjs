import assert from "node:assert/strict";
import test from "node:test";
import { emojiKey, reactionWith, withOwnChange, withoutOwnReaction } from "../../src/lib/reactions.ts";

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

test("picking an emoji names it as the message carries it and says whether one reacted so", () => {
  const shown = message([
    { emoji: "👍", count: 2, reacted: true },
    { emoji: "🎉", count: 1 },
  ]);
  assert.deepEqual(reactionWith(shown, "👍"), { emoji: "👍", reacted: true });
  assert.deepEqual(reactionWith(shown, "🎉"), { emoji: "🎉", reacted: false });
  assert.deepEqual(reactionWith(shown, "👀"), { emoji: "👀", reacted: false });
});

const PLAIN = "\u2764";
const PICTURE = "\u2764\uFE0F";

test("the key of an emoji drops its variation selectors and nothing else", () => {
  // An emoji whose base is text by default.
  assert.equal(emojiKey(PICTURE), PLAIN);
  assert.equal(emojiKey(PLAIN), PLAIN);
  assert.equal(emojiKey("\u2764\uFE0E"), PLAIN);
  // Keycaps, flags and joined sequences.
  assert.equal(emojiKey("1\uFE0F\u20E3"), "1\u20E3");
  assert.equal(emojiKey("🇩🇪"), "🇩🇪");
  assert.equal(emojiKey("🏳\uFE0F\u200D🌈"), "🏳\u200D🌈");
  assert.equal(emojiKey("🏳\uFE0F\u200D⚧\uFE0F"), "🏳\u200D⚧");
  assert.equal(emojiKey("👨\u200D\u2764\uFE0F\u200D👨"), "👨\u200D\u2764\u200D👨");
  // A skin tone makes another emoji.
  assert.equal(emojiKey("👍🏽"), "👍🏽");
  assert.notEqual(emojiKey("👍🏽"), emojiKey("👍"));
  assert.notEqual(emojiKey("👍🏽"), emojiKey("👍🏿"));
});

test("two spellings of an emoji are one reaction, under the spelling the message carries", () => {
  const shown = message([
    { emoji: PLAIN, count: 2, reacted: true },
    { emoji: "1\uFE0F\u20E3", count: 1, reacted: false },
    { emoji: "👍", count: 1, reacted: true },
  ]);
  // The picker offers the picture; the message carries the plain heart, and that is the one to take back.
  assert.deepEqual(reactionWith(shown, PICTURE), { emoji: PLAIN, reacted: true });
  assert.deepEqual(reactionWith(shown, "1\u20E3"), { emoji: "1\uFE0F\u20E3", reacted: false });
  // Another skin tone is another reaction.
  assert.deepEqual(reactionWith(shown, "👍🏽"), { emoji: "👍🏽", reacted: false });

  // The take-back names the spelling the message shows, and so does the event about it.
  assert.deepEqual(withoutOwnReaction(shown, PLAIN).reactions[0], { emoji: PLAIN, count: 1, reacted: false });
  assert.equal(withoutOwnReaction(shown, "👍🏽"), shown);
  const heard = message([{ emoji: PLAIN, count: 2 }]);
  assert.deepEqual(withOwnChange(heard, { emoji: PLAIN, memberId: "ich", added: true }, "ich").reactions, [
    { emoji: PLAIN, count: 2, reacted: true },
  ]);
});

test("a change to one spelling says nothing about another the message still lists", () => {
  // A pod of the previous release removed the own picture; the own plain heart is still there.
  const heard = message([{ emoji: PLAIN, count: 1, reacted: true }]);
  assert.deepEqual(withOwnChange(heard, { emoji: PICTURE, memberId: "ich", added: false }, "ich").reactions, [
    { emoji: PLAIN, count: 1, reacted: true },
  ]);
  assert.deepEqual(
    withOwnChange(
      message([
        { emoji: PLAIN, count: 1, reacted: true },
        { emoji: PICTURE, count: 1, reacted: true },
      ]),
      { emoji: PICTURE, memberId: "ich", added: false },
      "ich",
    ).reactions,
    [
      { emoji: PLAIN, count: 1, reacted: true },
      { emoji: PICTURE, count: 1, reacted: false },
    ],
  );
  // The take-back of the picture is answered late; another response has meanwhile shown the message without it.
  const later = message([{ emoji: PLAIN, count: 1, reacted: true }]);
  assert.equal(withoutOwnReaction(later, PICTURE), later);
});

test("where a server of the previous release lists two spellings, each is its own entry", () => {
  const shown = message([
    { emoji: PLAIN, count: 1, reacted: false },
    { emoji: PICTURE, count: 1, reacted: true },
  ]);
  // The own chip means its own entry, not the first one with the same key.
  assert.deepEqual(reactionWith(shown, PICTURE), { emoji: PICTURE, reacted: true });
  assert.deepEqual(reactionWith(shown, PLAIN), { emoji: PLAIN, reacted: false });
  assert.deepEqual(
    withoutOwnReaction(shown, PICTURE).reactions.map((reaction) => reaction.emoji),
    [PLAIN],
  );
  assert.deepEqual(withOwnChange(shown, { emoji: PICTURE, memberId: "ich", added: false }, "ich").reactions, [
    { emoji: PLAIN, count: 1, reacted: false },
    { emoji: PICTURE, count: 1, reacted: false },
  ]);
});
