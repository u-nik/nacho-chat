import assert from "node:assert/strict";
import test from "node:test";
import { isSelfDeleting, nextTick, offersSelfDeleting, standingTo, timeLeft } from "../../src/lib/self-deleting.ts";

const ON = { settings: { selfDeletingMessages: true } };
const ada = { id: "m-ada", self: true };
const ben = { id: "m-ben", self: false };
const CHANNEL = { kind: "public", participants: [], shared: null };

test("a message without the mark is an ordinary one, whether the server names it or not", () => {
  assert.equal(isSelfDeleting({}), false);
  assert.equal(isSelfDeleting({ selfDeleting: null }), false);
  assert.equal(isSelfDeleting({ selfDeleting: { readableSeconds: 60, endsAt: "2030-03-12T12:00:00Z" } }), true);
});

test("the composer offers it where the space allows it, in channels and direct messages", () => {
  assert.equal(offersSelfDeleting(ON, CHANNEL, false), true);
  assert.equal(offersSelfDeleting(ON, { ...CHANNEL, kind: "private" }, false), true);
  assert.equal(offersSelfDeleting(ON, { kind: "dm", participants: [ada, ben] }, false), true);
  assert.equal(offersSelfDeleting({ settings: { selfDeletingMessages: false } }, CHANNEL, false), false);
  // A server of the previous release does not name the setting.
  assert.equal(offersSelfDeleting({ settings: {} }, CHANNEL, false), false);
});

test("the composer does not offer it in a thread, in the chat with oneself and in a shared channel", () => {
  assert.equal(offersSelfDeleting(ON, CHANNEL, true), false);
  assert.equal(offersSelfDeleting(ON, { kind: "dm", participants: [ada] }, false), false);
  assert.equal(offersSelfDeleting(ON, { ...CHANNEL, shared: { spaces: [] } }, false), false);
});

test("whoever was there when it was sent opens it; its author and those who came later do not", () => {
  const message = { createdAt: "2030-03-05T12:00:00.123456Z", author: { id: "m-ada" } };
  const joined = (joinedAt) => ({ membership: joinedAt === null ? null : { joinedAt } });
  assert.equal(standingTo(message, joined("2030-03-01T12:00:00Z"), "m-ada"), "author");
  assert.equal(standingTo(message, joined("2030-03-01T12:00:00Z"), "m-ben"), "reader");
  assert.equal(standingTo(message, joined("2030-03-05T12:00:00.123456Z"), "m-ben"), "reader");
  assert.equal(standingTo(message, joined("2030-03-05T12:00:01Z"), "m-ben"), "outsider");
  // Who only looks into a public channel.
  assert.equal(standingTo(message, joined(null), "m-ben"), "outsider");
});

test("the time left is in the unit that says enough, and never none before the end", () => {
  assert.deepEqual(timeLeft(0), { unit: "seconds", count: 0 });
  assert.deepEqual(timeLeft(1), { unit: "seconds", count: 1 });
  assert.deepEqual(timeLeft(59_000), { unit: "seconds", count: 59 });
  assert.deepEqual(timeLeft(60_000), { unit: "minutes", count: 1 });
  assert.deepEqual(timeLeft(60_001), { unit: "minutes", count: 2 });
  assert.deepEqual(timeLeft(600_000), { unit: "minutes", count: 10 });
  assert.deepEqual(timeLeft(3_600_000), { unit: "hours", count: 1, minutes: 0 });
  assert.deepEqual(timeLeft(86_400_000), { unit: "hours", count: 24, minutes: 0 });
  assert.deepEqual(timeLeft(86_399_000), { unit: "hours", count: 24, minutes: 0 });
  assert.deepEqual(timeLeft(5_400_000), { unit: "hours", count: 1, minutes: 30 });
});

test("the next tick is when the time left reads differently, and the end is not missed", () => {
  for (const start of [86_400_000, 3_601_500, 600_000, 60_001, 60_000, 1500, 1]) {
    let left = start;
    let ticks = 0;
    while (left > 0) {
      const step = nextTick(left);
      assert.ok(step > 0 && step <= 60_000, `${left}: ${step}`);
      // Just before the tick it still reads the same.
      assert.deepEqual(timeLeft(left - step + 1), timeLeft(left), `${left}`);
      left -= step;
      ticks += 1;
    }
    assert.equal(left, 0);
    // A tick a minute and, in the last one, a second: a day takes no more than that.
    assert.ok(ticks <= 1440 + 61, `${start}: ${ticks}`);
  }
  assert.equal(nextTick(0), 0);
  assert.equal(nextTick(-5), 0);
});
