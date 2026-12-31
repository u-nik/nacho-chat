import assert from "node:assert/strict";
import test from "node:test";
import { withSeen } from "../../src/lib/conversations.ts";
import { lastOfOthers, namesWhoHasSeen, seenBy, seenByEverybody, seenMarks } from "../../src/lib/seen.ts";

const person = (id, overrides = {}) => ({ id, name: id, kind: "person", status: "active", guest: false, ...overrides });
const ME = person("me");
const ADA = person("ada");
const BEN = person("ben");

const message = (seq, author = "me", overrides = {}) => ({
  id: `n${seq}`,
  seq,
  author: { id: author },
  deletedAt: null,
  ...overrides,
});

const conversation = (participants, seen) => ({
  id: "c1",
  participants,
  membership: { lastReadSeq: 0, unreadCount: 0, ...(seen === undefined ? {} : { seen }) },
});

const seenAs = (others, overrides = {}) => ({
  lastSeenSeq: 0,
  others: Object.entries(others).map(([memberId, lastSeenSeq]) => ({ memberId, lastSeenSeq })),
  ...overrides,
});

test("the newest own message carries the check mark, and the eye instead once it was seen", () => {
  const history = [message(1), message(2)];
  assert.deepEqual(seenMarks(history, "me", 0, true), { sent: "n2", seen: null });
  assert.deepEqual(seenMarks(history, "me", 2, true), { sent: null, seen: "n2" });
  assert.deepEqual(seenMarks([], "me", 0, true), { sent: null, seen: null });
});

test("the eye stays at the last message that was seen while a newer one carries the check mark", () => {
  assert.deepEqual(seenMarks([message(1), message(2), message(3), message(4)], "me", 2, true), {
    sent: "n4",
    seen: "n2",
  });
});

test("messages of others in between carry no mark and move none", () => {
  const history = [message(1), message(2, "ada"), message(3), message(4, "ada"), message(5, "ada")];
  // The number is that of an own message; one beyond it (a message was deleted since) means the one before.
  assert.deepEqual(seenMarks(history, "me", 1, true), { sent: "n3", seen: "n1" });
  assert.deepEqual(seenMarks(history, "me", 2, true), { sent: "n3", seen: "n1" });
  assert.deepEqual(seenMarks(history, "me", 3, true), { sent: null, seen: "n3" });
  assert.deepEqual(seenMarks([message(1, "ada")], "me", 0, true), { sent: null, seen: null });
});

test("a message on its way is not among those of the server: the marks stay where they were", () => {
  // The history holds what the server has; the outbox adds the rest below it.
  const history = [message(1), message(2)];
  assert.deepEqual(seenMarks(history, "me", 1, true), { sent: "n2", seen: "n1" });
  assert.deepEqual(seenMarks([...history, message(3)], "me", 1, true), { sent: "n3", seen: "n1" });
});

test("a deleted message carries no mark: the one before it does", () => {
  const history = [message(1), message(2, "me", { deletedAt: "2030-01-01T00:00:00Z" })];
  assert.deepEqual(seenMarks(history, "me", 0, true), { sent: "n1", seen: null });
  assert.deepEqual(seenMarks(history, "me", 2, true), { sent: null, seen: "n1" });
});

test("a section that does not reach the end shows only what belongs into it", () => {
  const older = [message(1), message(2), message(3, "ada")];
  // The newest message, and the last one that was seen, are further down.
  assert.deepEqual(seenMarks(older, "me", 7, false), { sent: null, seen: null });
  assert.deepEqual(seenMarks(older, "me", 1, false), { sent: null, seen: "n1" });
});

test("with one person their number counts, in a group the lowest one", () => {
  assert.equal(seenByEverybody(conversation([ME, ADA], seenAs({ ada: 4 })), "me"), 4);
  assert.equal(seenByEverybody(conversation([ME, ADA], seenAs({})), "me"), 0);
  const group = [ME, ADA, BEN];
  assert.equal(seenByEverybody(conversation(group, seenAs({ ada: 4, ben: 2 }, { everybodyShares: true })), "me"), 2);
  // Whoever does not share it is missing, like somebody who has seen nothing.
  assert.equal(seenByEverybody(conversation(group, seenAs({ ada: 4 }, { everybodyShares: false })), "me"), 0);
});

test("where nobody learns what was seen, there is no number and no name", () => {
  const without = conversation([ME, ADA, BEN]);
  assert.equal(seenByEverybody(without, "me"), null);
  assert.equal(namesWhoHasSeen(without, "me"), false);
  assert.deepEqual(seenBy(without, "me", 1), []);
  // Somebody who does not belong to a public channel.
  assert.equal(seenByEverybody({ participants: [], membership: null }, "me"), null);
});

test("nobody waits for a bot, nor for somebody who is gone, unless nobody else is left", () => {
  const bot = person("bot", { kind: "bot" });
  const gone = person("ben", { status: "deactivated" });
  assert.equal(seenByEverybody(conversation([ME, ADA, bot], seenAs({ ada: 3 })), "me"), 3);
  assert.equal(seenByEverybody(conversation([ME, ADA, gone], seenAs({ ada: 3, ben: 1 })), "me"), 3);
  assert.equal(seenByEverybody(conversation([ME, gone], seenAs({ ben: 1 })), "me"), 1);
});

test("a group names who has seen a message, in the order of its participants", () => {
  const group = conversation([ME, ADA, BEN], seenAs({ ben: 5, ada: 3 }));
  const names = (seq) => seenBy(group, "me", seq).map((member) => member.id);
  assert.deepEqual(names(3), ["ada", "ben"]);
  assert.deepEqual(names(4), ["ben"]);
  assert.deepEqual(names(6), []);
  assert.equal(namesWhoHasSeen(group, "me"), true);
  // With one person, the mark says it all; a bot beside them changes nothing.
  assert.equal(namesWhoHasSeen(conversation([ME, ADA], seenAs({})), "me"), false);
  assert.equal(namesWhoHasSeen(conversation([ME, ADA, person("bot", { kind: "bot" })], seenAs({})), "me"), false);
});

test("the newest message of somebody else is what is still to be seen", () => {
  assert.equal(lastOfOthers([message(1, "ada"), message(2, "ben"), message(3)], "me"), 2);
  assert.equal(lastOfOthers([message(1)], "me"), 0);
});

test("what was seen grows in the list and is never taken back by a late event", () => {
  const list = { items: [conversation([ME, ADA, BEN], seenAs({ ada: 3 })), { ...conversation([ME]), id: "c2" }] };
  const seen = (next) => next.items[0].membership.seen;
  assert.deepEqual(seen(withSeen(list, "c1", "ada", 5)).others, [{ memberId: "ada", lastSeenSeq: 5 }]);
  assert.deepEqual(seen(withSeen(list, "c1", "ben", 2)).others, [
    { memberId: "ada", lastSeenSeq: 3 },
    { memberId: "ben", lastSeenSeq: 2 },
  ]);
  assert.equal(withSeen(list, "c1", "ada", 2), list);
  assert.equal(withSeen(list, "c1", "ada", 3), list);
  // The person's own number, from their report.
  const own = withSeen(list, "c1", null, 9);
  assert.equal(seen(own).lastSeenSeq, 9);
  assert.deepEqual(seen(own).others, seen(list).others);
  assert.equal(withSeen(own, "c1", null, 4), own);
});

test("an event changes nothing where nobody learns what was seen, or in a conversation that is not in the list", () => {
  const list = { items: [conversation([ME, ADA])] };
  assert.equal(withSeen(list, "c1", "ada", 5), list);
  assert.equal(withSeen(list, "c9", "ada", 5), list);
  assert.equal(withSeen(undefined, "c1", "ada", 5), undefined);
});
