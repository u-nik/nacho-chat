import assert from "node:assert/strict";
import test from "node:test";
import { remindersInView } from "../../src/lib/realtime/reminders-in-view.ts";

// A window that records what it shows. `gone` names the messages whose reminder the person has dealt with.
function setup() {
  const gone = new Set();
  const inView = new Map();
  const read = [];
  const reminders = remindersInView({
    read: async (reminder) => {
      read.push(reminder.messageId);
      return gone.has(reminder.messageId) ? "gone" : `text of ${reminder.messageId}`;
    },
    show: (reminder, text, closed) => inView.set(reminder.messageId, { text, closed, at: reminder.at }),
    hide: (reminder) => inView.delete(reminder.messageId),
  });
  return { gone, inView, read, reminders };
}

const one = { spaceId: "a", messageId: "one" };
const two = { spaceId: "b", messageId: "two" };

test("a reminder comes up with its text, and one that is dealt with already does not", async () => {
  const { gone, inView, reminders } = setup();
  gone.add("two");
  await Promise.all([reminders.tell(one), reminders.tell(two)]);
  assert.deepEqual([...inView.keys()], ["one"]);
  assert.equal(inView.get("one").text, "text of one");
});

test("what the person deals with on another device goes, in the Space that changed", async () => {
  const { gone, inView, read, reminders } = setup();
  await Promise.all([reminders.tell(one), reminders.tell(two)]);
  gone.add("one");
  read.length = 0;
  await reminders.recheck("b");
  assert.deepEqual(read, ["two"]);
  assert.deepEqual([...inView.keys()], ["one", "two"]);
  await reminders.recheck("a");
  assert.deepEqual([...inView.keys()], ["two"]);
});

test("after a gap in the connection, every Space counts", async () => {
  const { gone, inView, reminders } = setup();
  await Promise.all([reminders.tell(one), reminders.tell(two)]);
  gone.add("one").add("two");
  await reminders.recheck();
  assert.equal(inView.size, 0);
});

test("one that is closed is not asked about again", async () => {
  const { inView, read, reminders } = setup();
  await reminders.tell(one);
  inView.get("one").closed();
  read.length = 0;
  await reminders.recheck("a");
  assert.deepEqual(read, []);
});

test("one dealt with while its text is on its way does not come up", async () => {
  const answers = [];
  const shown = [];
  const reminders = remindersInView({
    read: () => new Promise((resolve) => answers.push(resolve)),
    show: (reminder) => shown.push(reminder.messageId),
    hide: () => {},
  });
  const told = reminders.tell(one);
  const rechecked = reminders.recheck("a");
  answers[1]("gone");
  await rechecked;
  answers[0]("its text");
  await told;
  assert.deepEqual(shown, []);
});

test("the next reminder of a message outlasts what is still asked about the last", async () => {
  const { gone, inView, reminders } = setup();
  await reminders.tell({ ...one, at: 1 });
  gone.add("one");
  const rechecked = reminders.recheck("a");
  gone.delete("one");
  await reminders.tell({ ...one, at: 2 });
  await rechecked;
  assert.equal(inView.get("one").at, 2);
  // The toast of the first one reports late that it is out of view.
  const { closed } = inView.get("one");
  closed();
  await reminders.tell({ ...one, at: 3 });
  closed();
  reminders.stop();
  assert.equal(inView.size, 0);
});

test("with the session, everything goes, and nothing comes up any more", async () => {
  const { inView, reminders } = setup();
  await reminders.tell(one);
  const told = reminders.tell(two);
  reminders.stop();
  await told;
  assert.equal(inView.size, 0);
});
