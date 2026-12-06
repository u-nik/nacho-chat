import assert from "node:assert/strict";
import test from "node:test";
import { fallbackStep, focusSpot } from "../../src/lib/focus.ts";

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

const REVOKE = "BUTTON|Zurückziehen";
const RESEND = "BUTTON|Erneut senden";

test("verschwindet eine Zeile, geht der Fokus an dieselbe Schaltfläche der nächsten, am Ende an die der letzten", () => {
  // Die erste von drei Einladungen ist zurückgezogen; ihr „Zurückziehen“ hatte den Fokus.
  const lost = { signature: REVOKE, occurrence: 0, index: 1 };
  assert.equal(focusSpot(lost, [RESEND, REVOKE, RESEND, REVOKE]), 1);
  // Die letzte von zweien ist weg.
  assert.equal(focusSpot({ signature: REVOKE, occurrence: 1, index: 3 }, [RESEND, REVOKE]), 1);
});

test("Zeilen verschiedener Art: Der Fokus sucht dieselbe Schaltfläche, nicht dieselbe Nummer", () => {
  // Ein Link hat nur „Zurückziehen“, eine Einladung per E-Mail auch „Erneut senden“.
  assert.equal(focusSpot({ signature: REVOKE, occurrence: 0, index: 0 }, [RESEND, REVOKE]), 1);
});

test("gibt es keine Schaltfläche dieser Art mehr, geht der Fokus an dieselbe Nummer", () => {
  // „Erneut versuchen“ ist weg, die Liste steht da.
  assert.equal(
    focusSpot({ signature: "BUTTON|Erneut versuchen", occurrence: 0, index: 0 }, ["A|Thread", "A|Thread"]),
    0,
  );
  assert.equal(focusSpot({ signature: "BUTTON|Mehr laden", occurrence: 0, index: 5 }, ["A|Thread", "A|Thread"]), 1);
});

test("ist nichts mehr da, gibt es keine Stelle", () => {
  assert.equal(focusSpot({ signature: REVOKE, occurrence: 0, index: 0 }, []), null);
});
