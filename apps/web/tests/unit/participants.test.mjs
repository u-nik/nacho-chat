import assert from "node:assert/strict";
import test from "node:test";
import { DIRECT_OTHERS_MAX, LIMITS } from "../../src/constants/limits.ts";
import { isDirectSelection, offeredMembers, toggleSelected } from "../../src/lib/participants.ts";

const member = (id, name = id) => ({ id, name });

test("anwählen und abwählen; über der Höchstzahl kommt niemand dazu", () => {
  const ids = (list) => list.map((entry) => entry.id);
  assert.deepEqual(ids(toggleSelected([], member("m2"), 2)), ["m2"]);
  assert.deepEqual(ids(toggleSelected([member("m2")], member("m5"), 2)), ["m2", "m5"]);
  assert.deepEqual(ids(toggleSelected([member("m2"), member("m5")], member("m3"), 2)), ["m2", "m5"]);
  assert.deepEqual(ids(toggleSelected([member("m2"), member("m5")], member("m2"), 2)), ["m5"]);
  // Abgewählt wird nach der Kennung, auch wenn das Mitglied inzwischen anders heißt.
  assert.deepEqual(ids(toggleSelected([member("m2", "Grace")], member("m2", "Grace Hopper"), 2)), []);
});

test("die Eingabe bleibt unverändert", () => {
  const selected = [member("m2")];
  toggleSelected(selected, member("m5"), 2);
  toggleSelected(selected, member("m2"), 2);
  assert.deepEqual(selected, [member("m2")]);
});

test("angeboten wird, wer gefunden ist, ohne die eigene Person und ohne die schon Gewählten", () => {
  const found = [member("m1"), member("m2"), member("m3"), member("m5")];
  assert.deepEqual(
    offeredMembers(found, "m1", [member("m3")]).map((entry) => entry.id),
    ["m2", "m5"],
  );
  assert.deepEqual(offeredMembers(found, "m9", []).length, 4);
  assert.deepEqual(offeredMembers([], "m1", [member("m2")]), []);
});

test("eine Direktnachricht hat mit der eigenen Person höchstens so viele Teilnehmer wie im Vertrag", () => {
  assert.equal(DIRECT_OTHERS_MAX, LIMITS.directConversationMembers - 1);
  assert.equal(isDirectSelection([], DIRECT_OTHERS_MAX), false);
  assert.equal(isDirectSelection(["m2"], DIRECT_OTHERS_MAX), true);
  const most = Array.from({ length: DIRECT_OTHERS_MAX }, (_, index) => `m${index}`);
  assert.equal(isDirectSelection(most, DIRECT_OTHERS_MAX), true);
  assert.equal(isDirectSelection([...most, "mx"], DIRECT_OTHERS_MAX), false);
});
