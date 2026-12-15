import assert from "node:assert/strict";
import test from "node:test";
import { applyChanges, changedFields, hasChanges, sameValue } from "../../src/lib/record-form.ts";

test("only what the person changed counts as a change", () => {
  const base = { name: "Alpha", icon: "", open: true };
  assert.deepEqual(changedFields(base, { name: "Alpha", icon: "", open: true }), {});
  assert.deepEqual(changedFields(base, { name: "Beta", icon: "", open: false }), { name: "Beta", open: false });
});

test("a reverted value is no longer a change", () => {
  const base = { name: "Alpha" };
  assert.equal(hasChanges(changedFields(base, { name: "Alpha" })), false);
  assert.equal(hasChanges(changedFields(base, { name: "" })), true);
});

test("own changes stay on a newer state, everything else comes from the newer one", () => {
  const base = { name: "Alpha", icon: "🎉", open: true };
  const changes = changedFields(base, { name: "Alpha", icon: "🚀", open: true });
  const latest = { name: "Umbenannt", icon: "🎉", open: false };
  assert.deepEqual(applyChanges(latest, changes), { name: "Umbenannt", icon: "🚀", open: false });
});

test("the inputs stay unchanged", () => {
  const latest = { name: "Alpha" };
  applyChanges(latest, { name: "Beta" });
  assert.deepEqual(latest, { name: "Alpha" });
});

test("a field holding a list or an object counts by value, not by identity", () => {
  const steps = [{ id: "a", to: { kind: "run_channel" }, text: "Hallo" }];
  const base = { name: "Alpha", steps };
  // The same steps as new objects, as a response brings them: no change.
  assert.deepEqual(changedFields(base, { name: "Alpha", steps: structuredClone(steps) }), {});
  // Changed and changed back: no change either.
  const back = [{ ...steps[0], text: "Hallo" }];
  assert.equal(hasChanges(changedFields(base, { name: "Alpha", steps: back })), false);
  const other = [{ ...steps[0], to: { kind: "channel", conversationId: "c" } }];
  assert.deepEqual(changedFields(base, { name: "Alpha", steps: other }), { steps: other });
  assert.equal(sameValue([1, 2], [1, 2, 3]), false);
  assert.equal(sameValue({ a: 1 }, { a: 1, b: undefined }), false);
  assert.equal(sameValue({ a: [1] }, { a: [1] }), true);
  assert.equal(sameValue(null, {}), false);
  assert.equal(sameValue("x", "x"), true);
  // A date or a set is no bag of keys: two different ones are not the same.
  assert.equal(sameValue(new Date(0), new Date(1)), false);
  assert.equal(sameValue(new Set([1]), new Set([2])), false);
});
