import assert from "node:assert/strict";
import test from "node:test";
import { activates, isSequenceStep, needsModifier, recordingProblem } from "../../src/lib/shortcuts.ts";

const press = (key, modifiers = {}) => ({ key, ctrlKey: false, altKey: false, metaKey: false, ...modifiers });
const altGraph = { getModifierState: (key) => key === "AltGraph" };

test("a keyboard shortcut needs Ctrl or Meta; Shift alone is not enough", () => {
  for (const key of ["j", "J", "Enter", " ", "ArrowDown", "/"]) {
    assert.equal(needsModifier(press(key)), true, key);
  }
  assert.equal(needsModifier(press("J", { shiftKey: true })), true);
  assert.equal(needsModifier(press("k", { ctrlKey: true })), false);
  assert.equal(needsModifier(press("k", { metaKey: true })), false);
  assert.equal(needsModifier(press("K", { ctrlKey: true, shiftKey: true })), false);
});

test("Alt is enough only with a key that types nothing", () => {
  for (const key of ["ArrowDown", "ArrowUp", "Enter", "Tab", "Home", "PageDown"]) {
    assert.equal(needsModifier(press(key, { altKey: true })), false, key);
  }
  // On the Mac, Option with a letter types a character; the browser then reports that character.
  for (const key of ["l", "@", "å", "∆", " ", "7"]) {
    assert.equal(needsModifier(press(key, { altKey: true })), true, key);
  }
  assert.equal(needsModifier(press("L", { altKey: true, shiftKey: true })), true);
  // A dead key reports no character and still types: Option+E starts an accent on the Mac.
  for (const key of ["Dead", "Process", "Unidentified"]) {
    assert.equal(needsModifier(press(key, { altKey: true })), true, key);
  }
  assert.equal(needsModifier(press("l", { altKey: true, ctrlKey: true })), false);
  assert.equal(needsModifier(press("l", { altKey: true, metaKey: true })), false);
});

test("AltGr reports itself as Ctrl+Alt on Windows and still types", () => {
  assert.equal(needsModifier(press("@", { ctrlKey: true, altKey: true, ...altGraph })), true);
  assert.equal(needsModifier(press("€", { ctrlKey: true, altKey: true, ...altGraph })), true);
  assert.equal(needsModifier(press("ArrowDown", { ctrlKey: true, altKey: true, ...altGraph })), false);
  assert.equal(needsModifier(press("q", { ctrlKey: true, altKey: true, getModifierState: () => false })), false);
  // Nothing types with the Command key, even where the browser reports the Option key as AltGr.
  assert.equal(needsModifier(press("k", { metaKey: true, altKey: true, ...altGraph })), false);
});

test("function keys neither type nor operate anything", () => {
  assert.equal(needsModifier(press("F1")), false);
  assert.equal(needsModifier(press("F12")), false);
  assert.equal(needsModifier(press("F")), true);
  assert.equal(needsModifier(press("Fn")), true);
});

test("Enter and Space activate a button as long as no modifier key is pressed", () => {
  assert.equal(activates(press("Enter")), true);
  assert.equal(activates(press(" ")), true);
  assert.equal(activates(press("Enter", { ctrlKey: true })), false);
  assert.equal(activates(press(" ", { altKey: true })), false);
  assert.equal(activates(press("a")), false);
});

test("a step of a sequence types a character or is a shortcut of its own", () => {
  for (const key of ["g", "T", "7", "/", "ä"]) {
    assert.equal(isSequenceStep(press(key)), true, key);
  }
  assert.equal(isSequenceStep(press("k", { ctrlKey: true })), true);
  assert.equal(isSequenceStep(press("ArrowDown", { altKey: true })), true);
  assert.equal(isSequenceStep(press("F2")), true);
  // Option with a letter types a character on the Mac: outside a text field that is a step like any letter.
  assert.equal(isSequenceStep(press("©", { altKey: true })), true);
  assert.equal(isSequenceStep(press("Dead")), true);
  // These operate the page: a list, a button, the scroll position.
  for (const key of ["Enter", " ", "ArrowDown", "Home", "PageDown", "Escape"]) {
    assert.equal(isSequenceStep(press(key)), false, key);
  }
});

test("one key press is a combination, two are a sequence", () => {
  assert.equal(recordingProblem([press("k", { metaKey: true })]), null);
  assert.equal(recordingProblem([press("g")]), "needsModifier");
  assert.equal(recordingProblem([press("g"), press("t")]), null);
  assert.equal(recordingProblem([press("k", { ctrlKey: true }), press("t")]), null);
  assert.equal(recordingProblem([press("g"), press("Enter")]), "operatesPage");
  assert.equal(recordingProblem([press("ArrowDown"), press("t")]), "operatesPage");
});
