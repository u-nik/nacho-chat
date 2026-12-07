import assert from "node:assert/strict";
import test from "node:test";
import { readReportDue } from "../../src/lib/read-state.ts";

const READING = {
  lastReadSeq: 4,
  lastLoadedSeq: 7,
  watching: true,
  held: false,
  reporting: false,
  sending: false,
  failedSeq: null,
};

test("wer das Ende des Verlaufs sieht, meldet den Lesestand, und nur vorwärts", () => {
  assert.equal(readReportDue(READING), true);
  assert.equal(readReportDue({ ...READING, lastLoadedSeq: 4 }), false);
  assert.equal(readReportDue({ ...READING, lastLoadedSeq: 3 }), false);
  assert.equal(readReportDue({ ...READING, watching: false }), false);
  // Wer nicht dazugehört, hat keinen Lesestand.
  assert.equal(readReportDue({ ...READING, lastReadSeq: null }), false);
});

test("neben einer eigenen Nachricht geht keine Meldung hinaus", () => {
  // Der Server setzt beim Senden den Lesestand auf die eigene Nachricht; eine Meldung mit dem Stand von vorher setzte ihn dahinter zurück.
  assert.equal(readReportDue({ ...READING, sending: true }), false);
  assert.equal(readReportDue({ ...READING, sending: false }), true);
});

test("als ungelesen Markiertes bleibt stehen, und eine Meldung läuft nie doppelt", () => {
  assert.equal(readReportDue({ ...READING, held: true }), false);
  assert.equal(readReportDue({ ...READING, reporting: true }), false);
});

test("ein Stand, dessen Meldung scheiterte, wird nicht in einer Schleife wiederholt", () => {
  assert.equal(readReportDue({ ...READING, failedSeq: 7 }), false);
  assert.equal(readReportDue({ ...READING, failedSeq: 6 }), true);
});
