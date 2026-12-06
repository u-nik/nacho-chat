import assert from "node:assert/strict";
import test from "node:test";
import { fallbackStep } from "../../src/lib/focus.ts";

test("ohne Vormerkung bewegt sich der Fokus nie", () => {
  assert.deepEqual(fallbackStep(false, false, false, true), { focus: false, expecting: false });
});

test("verschwindet die Meldung während des Versuchs, geht der Fokus sofort an das bleibende Element und die Vormerkung bleibt bis zum Ende", () => {
  // Der erste Abruf war gescheitert: Mit dem neuen ist die Meldung samt Schaltfläche weg.
  assert.deepEqual(fallbackStep(true, false, true, true), { focus: true, expecting: true });
  // Er gelingt; der Fokus steht schon am Element.
  assert.deepEqual(fallbackStep(true, false, false, false), { focus: false, expecting: false });
});

test("bleibt die Meldung stehen und scheitert der Versuch erneut, bleibt der Fokus an der Schaltfläche und die Vormerkung verfällt", () => {
  // Weitere Seiten: Die Meldung bleibt während des Versuchs.
  assert.deepEqual(fallbackStep(true, true, true, false), { focus: false, expecting: true });
  // Er scheitert wieder.
  assert.deepEqual(fallbackStep(true, true, false, false), { focus: false, expecting: false });
  // Später verschwindet die Meldung durch etwas anderes: Der Fokus bleibt, wo er ist.
  assert.deepEqual(fallbackStep(false, false, false, true), { focus: false, expecting: false });
});

test("gelingt der Versuch erst am Ende, geht der Fokus dann an das bleibende Element", () => {
  assert.deepEqual(fallbackStep(true, true, true, false), { focus: false, expecting: true });
  assert.deepEqual(fallbackStep(true, false, false, true), { focus: true, expecting: false });
});

test("hat die Person den Fokus selbst woanders hingesetzt, bleibt er dort", () => {
  assert.deepEqual(fallbackStep(true, false, false, false), { focus: false, expecting: false });
});
