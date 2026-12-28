import assert from "node:assert/strict";
import test from "node:test";
import { viewportFrame } from "../../src/lib/viewport.ts";

test("without a visual viewport the layout follows the window", () => {
  assert.equal(viewportFrame(800, null), null);
});

test("the on-screen keyboard takes the lower part: the app ends above it", () => {
  assert.deepEqual(viewportFrame(844, { height: 508, offsetTop: 0, scale: 1 }), {
    top: 0,
    height: 508,
    keyboard: true,
    low: false,
  });
});

test("above the keyboard of a small phone, the app has as little room as in a low window", () => {
  assert.deepEqual(viewportFrame(667, { height: 380, offsetTop: 0, scale: 1 }), {
    top: 0,
    height: 380,
    keyboard: true,
    low: true,
  });
  // A window that is low by itself is the matter of the media query.
  assert.equal(viewportFrame(390, { height: 390, offsetTop: 0, scale: 1 })?.low, false);
});

test("a browser bar that comes and goes is not a keyboard", () => {
  assert.deepEqual(viewportFrame(844, { height: 780, offsetTop: 0, scale: 1 }), {
    top: 0,
    height: 780,
    keyboard: false,
    low: false,
  });
});

test("a viewport scrolled down by the browser starts lower and does not reach past the window", () => {
  assert.deepEqual(viewportFrame(844, { height: 508, offsetTop: 300, scale: 1 }), {
    top: 300,
    height: 508,
    keyboard: true,
    low: false,
  });
  assert.deepEqual(viewportFrame(844, { height: 600, offsetTop: 300, scale: 1 }), {
    top: 300,
    height: 544,
    keyboard: true,
    low: false,
  });
});

test("while zoomed, the layout does not shrink with the visible part", () => {
  assert.equal(viewportFrame(844, { height: 422, offsetTop: 120, scale: 2 }), null);
  assert.notEqual(viewportFrame(844, { height: 840, offsetTop: 0, scale: 1.005 }), null);
});
