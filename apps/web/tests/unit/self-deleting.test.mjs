import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import {
  isSelfDeleting,
  laterCount,
  nextTick,
  offersSelfDeleting,
  standingTo,
  timeLeft,
} from "../../src/lib/self-deleting.ts";
import {
  beginOrdinary,
  choiceKey,
  choose,
  followChoice,
  forgetChoice,
  storedChoice,
  useSelfDeletingStore,
} from "../../src/lib/self-deleting-store.ts";

const membership = { memberId: "m-ada" };
const ON = { settings: { selfDeletingMessages: true }, membership };
const ada = { id: "m-ada", kind: "person", status: "active" };
const ben = { id: "m-ben", kind: "person", status: "active" };
const helper = { id: "m-helper", kind: "bot", status: "active" };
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
  assert.equal(offersSelfDeleting({ settings: { selfDeletingMessages: false }, membership }, CHANNEL, false), false);
  // A server of the previous release does not name the setting.
  assert.equal(offersSelfDeleting({ settings: {}, membership }, CHANNEL, false), false);
});

test("the composer does not offer it where nobody could open it: in the chat with oneself, or with a bot alone", () => {
  const direct = (...participants) => offersSelfDeleting(ON, { kind: "dm", participants }, false);
  assert.equal(direct(ada), false);
  assert.equal(direct(ada, helper), false);
  assert.equal(direct(ada, { ...ben, status: "deactivated" }), false);
  assert.equal(direct(ada, helper, ben), true);
});

test("the composer does not offer it in a thread and in a shared channel", () => {
  assert.equal(offersSelfDeleting(ON, CHANNEL, true), false);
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

test("of two events, the one that says that more have opened a message wins", () => {
  assert.deepEqual(laterCount({ opened: 1, readers: 5 }, { opened: 2, readers: 5 }), { opened: 2, readers: 5 });
  assert.deepEqual(laterCount({ opened: 2, readers: 5 }, { opened: 1, readers: 5 }), { opened: 2, readers: 5 });
  // Somebody has left meanwhile.
  assert.deepEqual(laterCount({ opened: 2, readers: 5 }, { opened: 2, readers: 4 }), { opened: 2, readers: 4 });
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

// Just as much of the window as the store uses.
function fakeWindow() {
  const entries = new Map();
  const listeners = new Set();
  return {
    localStorage: {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => void entries.set(key, String(value)),
      removeItem: (key) => void entries.delete(key),
    },
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
    tell: (event) => {
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

beforeEach(() => {
  globalThis.window = fakeWindow();
  useSelfDeletingStore.setState({ places: {} });
});

afterEach(() => {
  delete globalThis.window;
});

const inTab = (place) => useSelfDeletingStore.getState().places[choiceKey("a-ada", place)];

test("what a composer has begun as a self-deleting message stays one after a reload, for this account and place", () => {
  choose("a-ada", "c-1", 600);
  assert.equal(inTab("c-1"), 600);
  assert.equal(storedChoice("a-ada", "c-1"), 600);
  assert.equal(storedChoice("a-ada", "c-2"), null);
  assert.equal(storedChoice("a-ben", "c-1"), null);
  choose("a-ada", "c-1", null);
  assert.equal(storedChoice("a-ada", "c-1"), null);
  // What nobody could have chosen here counts as an ordinary message.
  window.localStorage.setItem(choiceKey("a-ada", "c-1"), "61");
  assert.equal(storedChoice("a-ada", "c-1"), null);
});

test("the device keeps the choice until the message has arrived: before that, a reload brings its text back", () => {
  choose("a-ada", "c-1", 600);
  beginOrdinary("a-ada", "c-1");
  assert.equal(inTab("c-1"), null);
  assert.equal(storedChoice("a-ada", "c-1"), 600);
  forgetChoice("a-ada", "c-1");
  assert.equal(storedChoice("a-ada", "c-1"), null);

  // The next one was begun before the first had arrived.
  choose("a-ada", "c-1", 600);
  beginOrdinary("a-ada", "c-1");
  choose("a-ada", "c-1", 60);
  forgetChoice("a-ada", "c-1");
  assert.equal(storedChoice("a-ada", "c-1"), 60);
});

test("another tab with the same draft follows the choice", () => {
  const key = choiceKey("a-ada", "c-1");
  const stop = followChoice(key);
  window.tell({ key, newValue: "3600" });
  assert.equal(inTab("c-1"), 3600);
  window.tell({ key: choiceKey("a-ada", "c-2"), newValue: "60" });
  assert.equal(inTab("c-2"), undefined);
  window.tell({ key, newValue: null });
  assert.equal(inTab("c-1"), null);
  stop();
  window.tell({ key, newValue: "3600" });
  assert.equal(inTab("c-1"), null);
});
