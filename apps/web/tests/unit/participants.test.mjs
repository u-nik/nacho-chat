import assert from "node:assert/strict";
import test from "node:test";
import { DIRECT_OTHERS_MAX, LIMITS } from "../../src/constants/limits.ts";
import {
  isDirectSelection,
  matchingMembers,
  selectableMembers,
  toggleSelected,
  validSelection,
} from "../../src/lib/participants.ts";

const member = (id, name, status = "active") => ({ id, name, status, role: "member", displayName: "", joinedAt: "" });

const MEMBERS = [
  member("m1", "Ada Lovelace"),
  member("m2", "Grace Hopper"),
  member("m3", "Alan Turing", "deactivated"),
  member("m4", "", "removed"),
  member("m5", "Émilie du Châtelet"),
];

test("wählbar sind aktive Mitglieder, nicht die eigene Person und niemand, der schon dabei ist", () => {
  assert.deepEqual(
    selectableMembers(MEMBERS, "m1").map((entry) => entry.id),
    ["m2", "m5"],
  );
  assert.deepEqual(
    selectableMembers(MEMBERS, "m1", new Set(["m2"])).map((entry) => entry.id),
    ["m5"],
  );
  assert.deepEqual(selectableMembers([], "m1"), []);
});

test("die Suche findet jedes Wort irgendwo im Namen, ohne Rücksicht auf Groß und Klein", () => {
  const found = (search) => matchingMembers(MEMBERS, search, "de").map((entry) => entry.id);
  assert.deepEqual(found(""), ["m1", "m2", "m3", "m4", "m5"]);
  assert.deepEqual(found("   "), ["m1", "m2", "m3", "m4", "m5"]);
  assert.deepEqual(found("ada"), ["m1"]);
  assert.deepEqual(found("LOVE ad"), ["m1"]);
  // Akzente bleiben, was sie sind: „a“ findet kein „â“.
  assert.deepEqual(found("a"), ["m1", "m2", "m3"]);
  assert.deepEqual(found("e"), ["m1", "m2", "m5"]);
  assert.deepEqual(found("émilie"), ["m5"]);
  assert.deepEqual(found("ÉMILIE CHÂTELET"), ["m5"]);
  assert.deepEqual(found("niemand"), []);
});

test("die Suche vergleicht zusammengesetzte und zerlegte Zeichen gleich", () => {
  const decomposed = [member("m6", "Zoë")];
  assert.deepEqual(matchingMembers(decomposed, "zoë", "de").length, 1);
});

test("anwählen und abwählen; über der Höchstzahl kommt niemand dazu", () => {
  assert.deepEqual(toggleSelected([], "m2", 2), ["m2"]);
  assert.deepEqual(toggleSelected(["m2"], "m5", 2), ["m2", "m5"]);
  assert.deepEqual(toggleSelected(["m2", "m5"], "m3", 2), ["m2", "m5"]);
  assert.deepEqual(toggleSelected(["m2", "m5"], "m2", 2), ["m5"]);
});

test("die Eingabe bleibt unverändert", () => {
  const selected = ["m2"];
  toggleSelected(selected, "m5", 2);
  toggleSelected(selected, "m2", 2);
  assert.deepEqual(selected, ["m2"]);
});

test("von einer Auswahl gilt nur, wer noch wählbar ist", () => {
  const selectable = selectableMembers(MEMBERS, "m1");
  assert.deepEqual(validSelection(["m2", "m3", "m9"], selectable), ["m2"]);
  assert.deepEqual(validSelection([], selectable), []);
});

test("eine Direktnachricht hat mit der eigenen Person höchstens so viele Teilnehmer wie im Vertrag", () => {
  assert.equal(DIRECT_OTHERS_MAX, LIMITS.directConversationMembers - 1);
  assert.equal(isDirectSelection([], DIRECT_OTHERS_MAX), false);
  assert.equal(isDirectSelection(["m2"], DIRECT_OTHERS_MAX), true);
  const most = Array.from({ length: DIRECT_OTHERS_MAX }, (_, index) => `m${index}`);
  assert.equal(isDirectSelection(most, DIRECT_OTHERS_MAX), true);
  assert.equal(isDirectSelection([...most, "mx"], DIRECT_OTHERS_MAX), false);
});
