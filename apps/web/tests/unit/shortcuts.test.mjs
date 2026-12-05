import assert from "node:assert/strict";
import test from "node:test";
import { activates, needsModifier } from "../../src/lib/shortcuts.ts";

const press = (key, modifiers = {}) => ({ key, ctrlKey: false, altKey: false, metaKey: false, ...modifiers });

test("ein Tastenkürzel braucht Strg, Alt oder Meta; Umschalt allein reicht nicht", () => {
  for (const key of ["j", "J", "Enter", " ", "ArrowDown", "/"]) {
    assert.equal(needsModifier(press(key)), true, key);
  }
  assert.equal(needsModifier(press("J", { shiftKey: true })), true);
  assert.equal(needsModifier(press("k", { ctrlKey: true })), false);
  assert.equal(needsModifier(press("k", { metaKey: true })), false);
  assert.equal(needsModifier(press("ArrowDown", { altKey: true })), false);
});

test("Funktionstasten gelten auch allein", () => {
  assert.equal(needsModifier(press("F1")), false);
  assert.equal(needsModifier(press("F12")), false);
  assert.equal(needsModifier(press("F")), true);
  assert.equal(needsModifier(press("Fn")), true);
});

test("Enter und Leertaste lösen eine Schaltfläche aus, mit Modifikator nicht", () => {
  assert.equal(activates(press("Enter")), true);
  assert.equal(activates(press(" ")), true);
  assert.equal(activates(press("Enter", { ctrlKey: true })), false);
  assert.equal(activates(press("a")), false);
});
