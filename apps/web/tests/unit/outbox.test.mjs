import assert from "node:assert/strict";
import test from "node:test";
import { failed, isSending, pendingOutgoing, queued, retried, settled } from "../../src/lib/outbox.ts";

const NOW = new Date("2030-03-05T12:00:00Z");

test("a sent message waits under its client ID, and only once", () => {
  const outbox = queued([], "a", "Hallo", NOW);
  assert.deepEqual(outbox, [
    {
      clientId: "a",
      body: "Hallo",
      createdAt: "2030-03-05T12:00:00.000Z",
      status: "sending",
      error: null,
      mentions: [],
      mentionsAll: false,
      groupMentions: [],
      customEmoji: [],
      attachments: [],
      alsoInConversation: false,
      selfDeleting: null,
      marks: { priority: null, acknowledgementRequested: false },
    },
  ]);
  assert.deepEqual(queued(outbox, "a", "Hallo", NOW), outbox);
  assert.deepEqual(
    queued(outbox, "b", "Zweite", NOW).map((entry) => entry.clientId),
    ["a", "b"],
  );
});

test("a failure stays with its reason, a retry runs under the same client ID", () => {
  const error = new Error("no connection");
  const outbox = failed(queued(queued([], "a", "Erste", NOW), "b", "Zweite", NOW), "a", error);
  assert.deepEqual(
    outbox.map((entry) => [entry.clientId, entry.status, entry.error]),
    [
      ["a", "failed", error],
      ["b", "sending", null],
    ],
  );
  assert.deepEqual(
    retried(outbox, "a").map((entry) => [entry.clientId, entry.status, entry.error]),
    [
      ["a", "sending", null],
      ["b", "sending", null],
    ],
  );
});

test("once confirmed or discarded, the message no longer waits", () => {
  const outbox = queued(queued([], "a", "Erste", NOW), "b", "Zweite", NOW);
  assert.deepEqual(
    settled(outbox, "a").map((entry) => entry.clientId),
    ["b"],
  );
  assert.deepEqual(settled(outbox, "fremd"), outbox);
});

test("what is already in the history is not shown again as pending", () => {
  const outbox = queued(queued([], "a", "Erste", NOW), "b", "Zweite", NOW);
  const stored = (clientId, authorId) => ({ clientId, author: { id: authorId } });
  assert.deepEqual(
    pendingOutgoing(outbox, [stored("a", "ich")], "ich").map((entry) => entry.clientId),
    ["b"],
  );
  // The client ID belongs to the member: the same one from someone else is a different message.
  assert.deepEqual(
    pendingOutgoing(outbox, [stored("a", "jemand")], "ich").map((entry) => entry.clientId),
    ["a", "b"],
  );
  assert.deepEqual(pendingOutgoing([], [stored("a", "ich")], "ich"), []);
});

test("even a message considered failed no longer waits once it is in the history", () => {
  // The response got lost, the message arrived: without this, the message and its retry button would show side by side.
  const outbox = failed(queued(queued([], "a", "Erste", NOW), "b", "Zweite", NOW), "a", new Error("no connection"));
  const stored = (clientId, authorId) => ({ clientId, author: { id: authorId } });
  assert.deepEqual(
    pendingOutgoing(outbox, [stored("a", "ich")], "ich").map((entry) => [entry.clientId, entry.status]),
    [["b", "sending"]],
  );
  assert.deepEqual(
    pendingOutgoing(outbox, [stored(null, "ich"), stored("c", "ich")], "ich").map((entry) => entry.clientId),
    ["a", "b"],
  );
});

test("in flight is what is being sent right now; a failed message only waits for the person", () => {
  const sending = queued([], "a", "Erste", NOW);
  assert.equal(isSending([]), false);
  assert.equal(isSending(sending), true);
  const stuck = failed(sending, "a", new Error("no connection"));
  assert.equal(isSending(stuck), false);
  assert.equal(isSending(retried(stuck, "a")), true);
  assert.equal(isSending(queued(stuck, "b", "Zweite", NOW)), true);
});

test("a waiting message knows the names of those it mentions", () => {
  const picked = [{ id: "m1", name: "Ada" }];
  const [entry] = queued([], "a", "Hallo <@m1>", NOW, picked, true);
  assert.deepEqual(entry.mentions, picked);
  assert.equal(entry.mentionsAll, true);
  // The list belongs to the entry: what the composer does with its selection afterwards does not change it.
  assert.notEqual(entry.mentions, picked);
});

test("a message takes its files into the queue, even without text", () => {
  const files = [{ id: "f1", name: "bericht.pdf", size: 2048 }];
  const [entry] = queued([], "a", "", NOW, [], false, files);
  assert.deepEqual(entry.attachments, files);
  assert.equal(entry.body, "");
  // The list belongs to the entry: what the caller does with its own afterwards does not change it.
  files.push({ id: "f2", name: "später.txt", size: 1 });
  assert.equal(entry.attachments.length, 1);
});

test("a message on its way keeps the groups it mentions with their handle", () => {
  const [entry] = queued([], "a", "<@&g1>", NOW, [], false, [], [{ id: "g1", handle: "design" }]);
  assert.deepEqual(entry?.groupMentions, [{ id: "g1", handle: "design" }]);
});

test("a reply that also goes to the conversation keeps that across a failure and its retry", () => {
  const [plain] = queued([], "a", "Ja", NOW);
  assert.equal(plain?.alsoInConversation, false);
  const outbox = queued([], "a", "Ja", NOW, [], false, [], [], [], true);
  const [entry] = retried(failed(outbox, "a", new Error("no connection")), "a");
  assert.equal(entry?.alsoInConversation, true);
});

test("a message keeps its priority and its request across a failure and its retry", () => {
  const marks = { priority: "urgent", acknowledgementRequested: true };
  const outbox = queued([], "a", "Ja", NOW, [], false, [], [], [], false, null, marks);
  const [entry] = retried(failed(outbox, "a", new Error("no connection")), "a");
  assert.deepEqual(entry?.marks, marks);
  // One that deletes itself has a priority as well.
  const priority = { priority: "important", acknowledgementRequested: false };
  const covered = queued([], "b", "secret", NOW, [], false, [], [], [], false, 600, priority)[0];
  assert.equal(covered?.selfDeleting, 600);
  assert.deepEqual(covered?.marks, priority);
});

test("a message that deletes itself keeps for how long, across every attempt", () => {
  const outbox = queued([], "a", "secret", NOW, [], false, [], [], [], false, 600);
  assert.equal(outbox[0]?.selfDeleting, 600);
  assert.equal(retried(failed(outbox, "a", new Error("no connection")), "a")[0]?.selfDeleting, 600);
});
