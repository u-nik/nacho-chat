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

test("whoever sees the end of the history reports the read state, and only forward", () => {
  assert.equal(readReportDue(READING), true);
  assert.equal(readReportDue({ ...READING, lastLoadedSeq: 4 }), false);
  assert.equal(readReportDue({ ...READING, lastLoadedSeq: 3 }), false);
  assert.equal(readReportDue({ ...READING, watching: false }), false);
  // Whoever is not a member has no read state.
  assert.equal(readReportDue({ ...READING, lastReadSeq: null }), false);
});

test("no report goes out alongside an own message", () => {
  // On send the server sets the read state to the own message; a report with the earlier state would set it back
  // behind that message.
  assert.equal(readReportDue({ ...READING, sending: true }), false);
  assert.equal(readReportDue({ ...READING, sending: false }), true);
});

test("what is marked unread stays, and a report never runs twice", () => {
  assert.equal(readReportDue({ ...READING, held: true }), false);
  assert.equal(readReportDue({ ...READING, reporting: true }), false);
});

test("a state whose report failed is not retried in a loop", () => {
  assert.equal(readReportDue({ ...READING, failedSeq: 7 }), false);
  assert.equal(readReportDue({ ...READING, failedSeq: 6 }), true);
});
