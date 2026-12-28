import assert from "node:assert/strict";
import test from "node:test";
import { LONG_PRESS_SLOP_PX } from "../../src/constants/chat.ts";
import { meantBy, pressable, pressedElement, stillHolding, tapsOn } from "../../src/lib/press.ts";

test("a finger that moves a little still holds; one that moves further scrolls", () => {
  const start = { x: 100, y: 200, pointerId: 2 };
  assert.equal(stillHolding(start, start), true);
  assert.equal(stillHolding(start, { x: 100 + LONG_PRESS_SLOP_PX, y: 200, pointerId: 2 }), true);
  assert.equal(stillHolding(start, { x: 100, y: 200 - LONG_PRESS_SLOP_PX - 1, pointerId: 2 }), false);
  assert.equal(stillHolding(start, { x: 108, y: 208, pointerId: 2 }), false);
});

test("only the finger that holds can end the hold", () => {
  const start = { x: 100, y: 200, pointerId: 2 };
  // The mouse, reported where it last was after the layout changed (WebKit), or a second finger.
  assert.equal(stillHolding(start, { x: 296, y: 274, pointerId: 1 }), true);
  assert.equal(stillHolding(start, { x: 296, y: 274, pointerId: 2 }), false);
});

test("links and controls keep their own long press", () => {
  const inside = (match) => ({ closest: (selector) => (match !== null && selector.includes(match) ? {} : null) });
  assert.equal(pressable(inside(null)), true);
  assert.equal(pressable(inside("a[href]")), false);
  assert.equal(pressable(inside("button")), false);
  assert.equal(pressable(inside("textarea")), false);
  assert.equal(pressable(inside("[contenteditable='true']")), false);
});

test("a tap on an element is a click inside it, away from its links and controls", () => {
  const text = { closest: () => null };
  const button = { closest: (selector) => (selector.includes("button") ? {} : null) };
  const row = { contains: (other) => other === text || other === button };
  assert.equal(tapsOn(row, text), true);
  assert.equal(tapsOn(row, button), false);
  // A layer the element opened (its menu, an emoji picker) lies outside it; React hands on the click all the same.
  assert.equal(tapsOn(row, { closest: () => null }), false);
  // A disabled button lets its click through to the area around it, which keeps it.
  const area = { closest: (selector) => (selector.includes("data-own-taps") ? {} : null) };
  assert.equal(tapsOn({ contains: () => true }, area), false);
});

test("a click that a browser moves onto a name nearby belongs to what the finger went down on", () => {
  const text = { closest: () => null };
  const inName = { closest: () => null };
  const name = { contains: (other) => other === inName };
  const onName = { closest: (selector) => (selector === "[data-own-press]" ? name : null) };
  assert.equal(meantBy(onName, text), text);
  // Pressed on the name itself, or without a finger, by a key.
  assert.equal(meantBy(onName, inName), onName);
  assert.equal(meantBy(onName, null), onName);
  // Any other control keeps the click it gets.
  const button = { closest: () => null };
  assert.equal(meantBy(button, text), button);
});

test("a finger is on what lies under it, whatever the browser names; anything else on what it names", (t) => {
  class Element {}
  const [text, name] = [new Element(), new Element()];
  Object.assign(globalThis, { Element, document: { elementFromPoint: (x) => (x < 0 ? null : text) } });
  t.after(() => {
    delete globalThis.Element;
    delete globalThis.document;
  });
  assert.equal(pressedElement({ pointerType: "touch", clientX: 1, clientY: 1, target: name }), text);
  assert.equal(pressedElement({ pointerType: "touch", clientX: -1, clientY: 1, target: name }), name);
  // A screen reader presses without a place.
  assert.equal(pressedElement({ pointerType: "mouse", clientX: 0, clientY: 0, target: name }), name);
  assert.equal(pressedElement({ pointerType: "mouse", clientX: 0, clientY: 0, target: null }), null);
});
