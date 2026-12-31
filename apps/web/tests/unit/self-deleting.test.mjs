import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  isSelfDeleting,
  laterCount,
  nextTick,
  offersSelfDeleting,
  standingTo,
  timeLeft,
} from "../../src/lib/self-deleting.ts";
import { choiceKey, parseChoice } from "../../src/lib/self-deleting-store.ts";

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

// Just as much of the window as the store uses, for two tabs of one browser: they share the storage, and each hears what
// the other changes there, not what it changes itself.
function browser() {
  const entries = new Map();
  const listeners = [new Set(), new Set()];
  const windowOf = (tab) => {
    const change = (key, value) => {
      const oldValue = entries.get(key) ?? null;
      if (oldValue === value) {
        return;
      }
      if (value === null) {
        entries.delete(key);
      } else {
        entries.set(key, value);
      }
      for (const listener of listeners[1 - tab]) {
        listener({ key, newValue: value });
      }
    };
    return {
      localStorage: {
        getItem: (key) => entries.get(key) ?? null,
        setItem: (key, value) => change(key, String(value)),
        removeItem: (key) => change(key, null),
      },
      addEventListener: (_type, listener) => void listeners[tab].add(listener),
      removeEventListener: (_type, listener) => void listeners[tab].delete(listener),
    };
  };
  return [windowOf(0), windowOf(1)];
}

const ADA = "a-ada";
const HERE = "c-1";
let loads = 0;

// A tab with its own copy of the store and the composer of one conversation, whose text the test holds.
async function openTab(window, account = ADA) {
  loads += 1;
  const store = await import(`../../src/lib/self-deleting-store.ts?tab=${loads}`);
  const within = (run) => {
    globalThis.window = window;
    return run();
  };
  within(() => store.watchChoices(account));
  const tab = {
    text: "",
    chosen: () => within(() => store.choiceOf(store.useSelfDeletingStore.getState(), account, HERE, tab.text === "")),
    choose: (seconds) => within(() => store.choose(account, HERE, seconds)),
    write: (next) => {
      within(() => store.textWritten(account, HERE, tab.text === "", next));
      tab.text = next;
    },
    send: (clientId) => {
      const seconds = tab.chosen();
      tab.text = "";
      if (seconds !== null) {
        within(() => store.handOver(account, HERE, clientId, seconds));
      }
      return seconds;
    },
    retry: (clientId, seconds) => within(() => store.handOverAgain(account, HERE, clientId, seconds)),
    settle: (clientId) => within(() => store.settleChoice(account, HERE, clientId, tab.text === "")),
  };
  return tab;
}

const stored = (window) => window.localStorage.getItem(choiceKey(ADA, HERE));

afterEach(() => {
  delete globalThis.window;
});

test("only one of the offered times counts, whatever the device holds", () => {
  assert.equal(parseChoice("600"), 600);
  for (const other of [null, "", "61", "600.0", "null"]) {
    assert.equal(parseChoice(other), null);
  }
});

test("a text begun as a self-deleting message is one after a reload too, for this account and place", async () => {
  const [window] = browser();
  const tab = await openTab(window);
  assert.equal(tab.chosen(), null);
  tab.choose(600);
  assert.equal(tab.chosen(), 600);
  tab.write("4711");
  // Whoever clears the field to begin again has not taken the choice back.
  tab.write("");
  assert.equal(tab.chosen(), 600);
  tab.write("0815");

  const reloaded = await openTab(window);
  reloaded.text = "0815";
  assert.equal(reloaded.chosen(), 600);
  reloaded.write("");
  assert.equal(reloaded.chosen(), 600);
  const other = await openTab(window, "a-ben");
  other.text = "0815";
  assert.equal(other.chosen(), null);

  reloaded.write("0816");
  reloaded.choose(null);
  assert.equal(reloaded.chosen(), null);
  assert.equal(stored(window), null);
});

test("the device keeps the choice until the server has the message, for the text that a reload brings back", async () => {
  const [window] = browser();
  const tab = await openTab(window);
  tab.choose(600);
  tab.write("4711");
  assert.equal(tab.send("m-1"), 600);
  assert.equal(tab.chosen(), null);
  const reloaded = await openTab(window);
  reloaded.text = "4711";
  assert.equal(reloaded.chosen(), 600);

  tab.settle("m-1");
  assert.equal(stored(window), null);
});

test("after a message that failed, a new text is an ordinary one, and stays that after a reload", async () => {
  const [window] = browser();
  const tab = await openTab(window);
  tab.choose(600);
  tab.write("4711");
  tab.send("m-1");
  tab.write("See you at nine");
  assert.equal(tab.chosen(), null);
  const reloaded = await openTab(window);
  reloaded.text = "See you at nine";
  assert.equal(reloaded.chosen(), null);
});

test("a message that arrives leaves alone what a later one needs", async () => {
  const [window] = browser();
  const tab = await openTab(window);
  tab.choose(600);
  tab.write("4711");
  tab.send("m-1");
  // It failed; a second one is written, the first is tried again, and the second sent before the first has arrived.
  tab.choose(60);
  tab.write("0815");
  tab.retry("m-1", 600);
  assert.equal(tab.chosen(), 60);
  assert.equal(tab.send("m-2"), 60);
  tab.settle("m-1");
  assert.equal(stored(window), "60");
  tab.settle("m-2");
  assert.equal(stored(window), null);

  // Tried again with nothing new begun, it needs the choice once more, also if somebody took it back meanwhile.
  tab.choose(600);
  tab.write("4711");
  tab.send("m-3");
  tab.choose(60);
  tab.choose(null);
  tab.retry("m-3", 600);
  assert.equal(tab.chosen(), null);
  assert.equal(stored(window), "600");
});

test("another tab shows the choice with the text, also one that has sent from there before", async () => {
  const [first, second] = browser();
  const ours = await openTab(first);
  const theirs = await openTab(second);
  theirs.choose(3600);
  theirs.write("4711");
  theirs.send("m-1");
  theirs.settle("m-1");

  ours.choose(600);
  // Without a text there is nothing to show elsewhere.
  assert.equal(theirs.chosen(), null);
  ours.write("0815");
  theirs.text = "0815";
  assert.equal(theirs.chosen(), 600);

  // One sends while the other goes on writing: the text that is left is still a self-deleting one.
  theirs.write("0815 and");
  ours.text = "0815 and";
  assert.equal(ours.send("m-2"), 600);
  theirs.write("0816");
  ours.text = "0816";
  assert.equal(ours.chosen(), 600);
  ours.settle("m-2");
  assert.equal(theirs.chosen(), 600);
  assert.equal(ours.chosen(), 600);
  theirs.choose(null);
  assert.equal(ours.chosen(), null);
});
