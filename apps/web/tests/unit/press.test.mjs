import assert from "node:assert/strict";
import test from "node:test";
import { LONG_PRESS_SLOP_PX } from "../../src/constants/chat.ts";
import { pressable, stillHolding, tapsOn } from "../../src/lib/press.ts";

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
