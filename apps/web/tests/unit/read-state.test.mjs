import assert from "node:assert/strict";
import test from "node:test";
import { mayHoldNotice, readAllCalls, readReportDue, threadReadDue } from "../../src/lib/read-state.ts";

const READING = {
  lastReadSeq: 4,
  lastLoadedSeq: 7,
  lastSeenSeq: null,
  lastOthersSeq: 7,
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

test("a direct message marked as read without looking is reported once more when it is in view", () => {
  const readByHand = { ...READING, lastReadSeq: 7, lastSeenSeq: 4 };
  assert.equal(readReportDue(readByHand), true);
  assert.equal(readReportDue({ ...readByHand, watching: false }), false);
  assert.equal(readReportDue({ ...readByHand, held: true }), false);
  assert.equal(readReportDue({ ...readByHand, sending: true }), false);
  assert.equal(readReportDue({ ...readByHand, lastSeenSeq: 7 }), false);
  // Seeing one's own messages tells nobody anything.
  assert.equal(readReportDue({ ...readByHand, lastOthersSeq: 4 }), false);
  // Where nobody learns it, the read state alone decides.
  assert.equal(readReportDue({ ...readByHand, lastSeenSeq: null }), false);
  // An older section never sets the read state back.
  assert.equal(readReportDue({ ...readByHand, lastReadSeq: 8 }), false);
});

test("everything goes out in one call, a long list of conversations in several", () => {
  assert.deepEqual(readAllCalls(null, 2), [{}]);
  assert.deepEqual(readAllCalls(["a", "b"], 2), [{ conversationIds: ["a", "b"] }]);
  assert.deepEqual(readAllCalls(["a", "b", "c"], 2), [{ conversationIds: ["a", "b"] }, { conversationIds: ["c"] }]);
  // An empty list would be refused, and must not become the whole Space.
  assert.deepEqual(readAllCalls([], 2), []);
});

const THREAD = {
  following: true,
  lastReadSeq: 2,
  noticeSeq: null,
  lastSeq: 5,
  watching: true,
  reporting: false,
  sending: false,
  failedSeq: null,
};

test("whoever follows a thread reports reading what came after their read state", () => {
  assert.equal(threadReadDue(THREAD), true);
  assert.equal(threadReadDue({ ...THREAD, lastSeq: 2 }), false);
  assert.equal(threadReadDue({ ...THREAD, watching: false }), false);
  assert.equal(threadReadDue({ ...THREAD, reporting: true }), false);
  assert.equal(threadReadDue({ ...THREAD, sending: true }), false);
  assert.equal(threadReadDue({ ...THREAD, failedSeq: 5 }), false, "a failed report is not repeated in a loop");
});

test("whoever does not follow reports reading only a reply a group notified them of, once it is in view", () => {
  const outside = { ...THREAD, following: false, lastReadSeq: 0 };
  assert.equal(threadReadDue(outside), false, "without a notice there is no read state");
  assert.equal(threadReadDue({ ...outside, noticeSeq: 4 }), true);
  assert.equal(threadReadDue({ ...outside, noticeSeq: 5 }), true);
  assert.equal(threadReadDue({ ...outside, noticeSeq: 6 }), false, "the reply is not loaded yet");
  assert.equal(threadReadDue({ ...outside, noticeSeq: 4, watching: false }), false);
});

test("a mention may bring a notice to a thread the person does not follow, or one that is still loading", () => {
  assert.equal(mayHoldNotice({ following: false }), true);
  // Its first answer may predate the notification.
  assert.equal(mayHoldNotice(undefined), true);
  // A thread the person follows knows its read state already.
  assert.equal(mayHoldNotice({ following: true }), false);
});
