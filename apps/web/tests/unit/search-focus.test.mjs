import assert from "node:assert/strict";
import test from "node:test";
import { focusSearchField, registerSearchField } from "../../src/lib/search-focus.ts";

test("ohne offene Suche nimmt kein Suchfeld den Fokus", () => {
  assert.equal(focusSearchField(), false);
});

test("steht das Suchfeld, nimmt es den Fokus, bis es abgemeldet ist", () => {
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

test("meldet sich das alte Feld erst nach dem neuen ab, bleibt das neue angemeldet", () => {
  const calls = [];
  const unregisterOld = registerSearchField(() => calls.push("alt"));
  const unregisterNew = registerSearchField(() => calls.push("neu"));
  unregisterOld();
  assert.equal(focusSearchField(), true);
  assert.deepEqual(calls, ["neu"]);
  unregisterNew();
});
