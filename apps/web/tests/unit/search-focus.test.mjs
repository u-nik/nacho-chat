import assert from "node:assert/strict";
import test from "node:test";
import { focusSearchField, registerSearchField } from "../../src/lib/search-focus.ts";

test("without an open search no search field takes focus", () => {
  assert.equal(focusSearchField(), false);
});

test("once the search field is there, it takes focus until it is unregistered", () => {
  let focused = 0;
  const unregister = registerSearchField(() => {
    focused += 1;
  });
  assert.equal(focusSearchField(), true);
  assert.equal(focused, 1);
  unregister();
  assert.equal(focusSearchField(), false);
  assert.equal(focused, 1);
});

test("if the old field unregisters only after the new one registered, the new one stays registered", () => {
  const calls = [];
  const unregisterOld = registerSearchField(() => calls.push("alt"));
  const unregisterNew = registerSearchField(() => calls.push("neu"));
  unregisterOld();
  assert.equal(focusSearchField(), true);
  assert.deepEqual(calls, ["neu"]);
  unregisterNew();
});
