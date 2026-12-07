import assert from "node:assert/strict";
import test from "node:test";
import { applyChanges, changedFields, hasChanges } from "../../src/lib/record-form.ts";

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
