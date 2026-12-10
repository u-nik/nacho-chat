import assert from "node:assert/strict";
import test from "node:test";
import { historyStep, layerStore, openLayer, topLayer } from "../../src/lib/layers.ts";

const at = (position) => historyStep({ open: false, marked: false, settling: false, forward: false, ...position });

test("an open layer gets an entry of its own in the history, once", () => {
  assert.equal(at({ open: true }), "push");
  assert.equal(at({ open: true, marked: true }), null);
});

test("an entry of a layer that is no longer open is left going back, but not going forward", () => {
  assert.equal(at({ marked: true }), "back");
  assert.equal(at({ marked: true, forward: true }), null);
  assert.equal(at({}), null);
});

test("while a step of the history is on its way, nothing is added or removed", () => {
  assert.equal(at({ open: true, settling: true }), null);
  assert.equal(at({ marked: true, settling: true }), null);
});

test("the back button closes the topmost layer, which leaves the stack only by itself", () => {
  const closed = [];
  const removeLower = openLayer({ close: () => closed.push("lower") });
  const removeUpper = openLayer({ close: () => closed.push("upper") });
  const removeMiddle = openLayer({ close: () => closed.push("middle") });
  removeMiddle();
  assert.equal(layerStore.getState().layers.length, 2);

  // A layer that asks first and stays open is still on top.
  topLayer()?.close();
  assert.deepEqual(closed, ["upper"]);
  assert.equal(layerStore.getState().layers.length, 2);

  // Once it has closed, the one below is on top; taking it away twice changes nothing.
  removeUpper();
  removeUpper();
  topLayer()?.close();
  assert.deepEqual(closed, ["upper", "lower"]);
  removeLower();
  assert.equal(topLayer(), null);
});
