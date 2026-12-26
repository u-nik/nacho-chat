import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  bodyProblem,
  enterSends,
  isArrowUp,
  isComposing,
  isSubmitKey,
  remainingNearLimit,
  revealsKeyboard,
} from "../../src/lib/composer.ts";

test("counted in characters of the stored text: line endings and outer whitespace do not fill the limit", () => {
  const room = "a".repeat(LIMITS.messageLength - 3);
  assert.equal(remainingNearLimit(`${room}abc  `), 0);
  assert.equal(remainingNearLimit(`${room}a\r\nb`), 0);
  assert.equal(remainingNearLimit(`\n\n${room}👍🏽`), 1);
});

test("empty text and text of only whitespace do not send", () => {
  assert.equal(bodyProblem(""), "required");
  assert.equal(bodyProblem(" \n\t "), "required");
  assert.equal(bodyProblem("ok"), null);
});

test("the limit applies to the trimmed text: the client is never stricter than the server", () => {
  const full = "ä".repeat(LIMITS.messageLength);
  assert.equal(bodyProblem(full), null);
  assert.equal(bodyProblem(`\n\n${full}   \n`), null);
  assert.equal(bodyProblem(`${full}x`), "too_long");
  // An emoji is one character, even if it takes two code units.
  assert.equal(bodyProblem("👍".repeat(LIMITS.messageLength)), null);
});

test("the counter appears only near the limit and goes negative beyond it", () => {
  assert.equal(remainingNearLimit("kurz"), null);
  assert.equal(remainingNearLimit("a".repeat(LIMITS.messageLength * 0.9 - 1)), null);
  assert.equal(remainingNearLimit("a".repeat(LIMITS.messageLength * 0.9)), LIMITS.messageLength * 0.1);
  assert.equal(remainingNearLimit("a".repeat(LIMITS.messageLength)), 0);
  assert.equal(remainingNearLimit("a".repeat(LIMITS.messageLength + 7)), -7);
});

test("Enter sends, Shift+Enter does not, and during a composition Enter does not either", () => {
  const enter = { key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 };
  assert.equal(isSubmitKey(enter), true);
  assert.equal(isSubmitKey({ ...enter, shiftKey: true }), false);
  assert.equal(isSubmitKey({ ...enter, isComposing: true }), false);
  // Some browsers report the composition only through the key code.
  assert.equal(isSubmitKey({ ...enter, keyCode: 229 }), false);
  assert.equal(isSubmitKey({ ...enter, key: "a", keyCode: 65 }), false);
});

test("during a composition every key belongs to the input method", () => {
  assert.equal(isComposing({ isComposing: false, keyCode: 27 }), false);
  assert.equal(isComposing({ isComposing: true, keyCode: 27 }), true);
  assert.equal(isComposing({ isComposing: false, keyCode: 229 }), true);
});

test("with a file the text may be missing, but even then it must not be too long", () => {
  assert.equal(bodyProblem("", true), null);
  assert.equal(bodyProblem(" \n ", true), null);
  assert.equal(bodyProblem("x".repeat(LIMITS.messageLength + 1), true), "too_long");
});

test("on a touch screen Enter starts a new line, until a hardware keyboard shows itself", () => {
  assert.equal(enterSends(false, false), true);
  assert.equal(enterSends(true, false), false);
  assert.equal(enterSends(true, true), true);
  const enter = { key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 };
  assert.equal(isSubmitKey(enter, false), false);
  assert.equal(isSubmitKey(enter, true), true);
});

test("a hardware keyboard shows itself through a modifier key; letters and Enter say nothing", () => {
  const plain = { key: "a", altKey: false, ctrlKey: false, metaKey: false };
  assert.equal(revealsKeyboard(plain), false);
  assert.equal(revealsKeyboard({ ...plain, key: "Enter" }), false);
  assert.equal(revealsKeyboard({ ...plain, key: "Shift" }), true);
  assert.equal(revealsKeyboard({ ...plain, metaKey: true }), true);
  assert.equal(revealsKeyboard({ ...plain, ctrlKey: true }), true);
});

test("arrow up counts on its own only: not with a modifier key, not during a composition", () => {
  const up = {
    key: "ArrowUp",
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    keyCode: 38,
  };
  assert.equal(isArrowUp(up), true);
  for (const modifier of ["shiftKey", "altKey", "ctrlKey", "metaKey"]) {
    assert.equal(isArrowUp({ ...up, [modifier]: true }), false, modifier);
  }
  assert.equal(isArrowUp({ ...up, isComposing: true }), false);
  assert.equal(isArrowUp({ ...up, keyCode: 229 }), false);
  assert.equal(isArrowUp({ ...up, key: "ArrowDown", keyCode: 40 }), false);
});
