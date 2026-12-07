import assert from "node:assert/strict";
import test from "node:test";
import { activates, needsModifier } from "../../src/lib/shortcuts.ts";

const press = (key, modifiers = {}) => ({ key, ctrlKey: false, altKey: false, metaKey: false, ...modifiers });
const altGraph = { getModifierState: (key) => key === "AltGraph" };

test("ein Tastenkürzel braucht Strg oder Meta; Umschalt allein reicht nicht", () => {
  for (const key of ["j", "J", "Enter", " ", "ArrowDown", "/"]) {
    assert.equal(needsModifier(press(key)), true, key);
  }
  assert.equal(needsModifier(press("J", { shiftKey: true })), true);
  assert.equal(needsModifier(press("k", { ctrlKey: true })), false);
  assert.equal(needsModifier(press("k", { metaKey: true })), false);
  assert.equal(needsModifier(press("K", { ctrlKey: true, shiftKey: true })), false);
});

test("Alt genügt nur mit einer Taste, die nichts schreibt", () => {
  for (const key of ["ArrowDown", "ArrowUp", "Enter", "Tab", "Home", "PageDown"]) {
    assert.equal(needsModifier(press(key, { altKey: true })), false, key);
  }
  // Auf dem Mac schreibt Wahl mit einem Buchstaben ein Zeichen; der Browser meldet dann dieses.
  for (const key of ["l", "@", "å", "∆", " ", "7"]) {
    assert.equal(needsModifier(press(key, { altKey: true })), true, key);
  }
  assert.equal(needsModifier(press("L", { altKey: true, shiftKey: true })), true);
  // Eine Tottaste meldet kein Zeichen und schreibt doch: Wahl+E beginnt auf dem Mac einen Akzent.
  for (const key of ["Dead", "Process", "Unidentified"]) {
    assert.equal(needsModifier(press(key, { altKey: true })), true, key);
  }
  assert.equal(needsModifier(press("l", { altKey: true, ctrlKey: true })), false);
  assert.equal(needsModifier(press("l", { altKey: true, metaKey: true })), false);
});

test("AltGr meldet sich unter Windows als Strg+Alt und schreibt doch", () => {
  assert.equal(needsModifier(press("@", { ctrlKey: true, altKey: true, ...altGraph })), true);
  assert.equal(needsModifier(press("€", { ctrlKey: true, altKey: true, ...altGraph })), true);
  assert.equal(needsModifier(press("ArrowDown", { ctrlKey: true, altKey: true, ...altGraph })), false);
  assert.equal(needsModifier(press("q", { ctrlKey: true, altKey: true, getModifierState: () => false })), false);
  // Mit der Befehlstaste schreibt nichts, auch wo der Browser die Wahltaste als AltGr meldet.
  assert.equal(needsModifier(press("k", { metaKey: true, altKey: true, ...altGraph })), false);
});

test("Funktionstasten schreiben und bedienen nichts", () => {
  assert.equal(needsModifier(press("F1")), false);
  assert.equal(needsModifier(press("F12")), false);
  assert.equal(needsModifier(press("F")), true);
  assert.equal(needsModifier(press("Fn")), true);
});

test("Enter und Leertaste lösen eine Schaltfläche aus, solange keine Zusatztaste gedrückt ist", () => {
  assert.equal(activates(press("Enter")), true);
  assert.equal(activates(press(" ")), true);
  assert.equal(activates(press("Enter", { ctrlKey: true })), false);
  assert.equal(activates(press(" ", { altKey: true })), false);
  assert.equal(activates(press("a")), false);
});
