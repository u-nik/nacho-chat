import assert from "node:assert/strict";
import test from "node:test";
import { applyChanges, changedFields, hasChanges } from "../../src/lib/record-form.ts";

test("nur was die Person geändert hat, gilt als Änderung", () => {
  const base = { name: "Alpha", icon: "", open: true };
  assert.deepEqual(changedFields(base, { name: "Alpha", icon: "", open: true }), {});
  assert.deepEqual(changedFields(base, { name: "Beta", icon: "", open: false }), { name: "Beta", open: false });
});

test("ein zurückgenommener Wert ist keine Änderung mehr", () => {
  const base = { name: "Alpha" };
  assert.equal(hasChanges(changedFields(base, { name: "Alpha" })), false);
  assert.equal(hasChanges(changedFields(base, { name: "" })), true);
});

test("eigene Änderungen bleiben auf einem neueren Stand, alles andere kommt vom neueren", () => {
  const base = { name: "Alpha", icon: "🎉", open: true };
  const changes = changedFields(base, { name: "Alpha", icon: "🚀", open: true });
  const latest = { name: "Umbenannt", icon: "🎉", open: false };
  assert.deepEqual(applyChanges(latest, changes), { name: "Umbenannt", icon: "🚀", open: false });
});

test("die Eingaben bleiben unverändert", () => {
  const latest = { name: "Alpha" };
  applyChanges(latest, { name: "Beta" });
  assert.deepEqual(latest, { name: "Alpha" });
});
