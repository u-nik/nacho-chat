import assert from "node:assert/strict";
import test from "node:test";
import {
  directsInView,
  registerDirects,
  requestDirectsFocus,
  takeDirectsFocus,
} from "../../src/lib/directs-in-view.ts";

const shown = (ids) => ({ view: "all", ids: () => ids, focusSearch: () => undefined });

test("the list is known while it is in view, as it stands there last", () => {
  assert.equal(directsInView(), null);
  const first = registerDirects(shown(["a", "b"]));
  const second = registerDirects(shown(["b", "a"]));
  // The effect that replaces it cleans up after the new one is there.
  first();
  assert.deepEqual(directsInView()?.ids(), ["b", "a"]);
  second();
  assert.equal(directsInView(), null);
});

test("focus goes on where it was asked for, once", () => {
  requestDirectsFocus("search", 0);
  assert.equal(takeDirectsFocus("back", 100), false);
  assert.equal(takeDirectsFocus("search", 100), true);
  assert.equal(takeDirectsFocus("search", 100), false);
});

test("a request nobody took in time expires", () => {
  requestDirectsFocus("entry", 0);
  assert.equal(takeDirectsFocus("entry", 60_000), false);
});
