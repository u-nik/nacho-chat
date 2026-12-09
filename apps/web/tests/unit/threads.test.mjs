import assert from "node:assert/strict";
import test from "node:test";
import { repliesStart, unreadReplies } from "../../src/lib/threads.ts";

// A followed thread on the root message `id` of conversation `conversationId`.
function thread(id, conversationId, overrides = {}) {
  return {
    root: { id, conversationId },
    following: true,
    lastReadSeq: 0,
    unreadCount: 0,
    ...overrides,
  };
}

function pages(...lists) {
  return lists.map((items) => ({ items, nextCursor: null }));
}

test("a thread opens around the linked reply, otherwise at its end", () => {
  assert.deepEqual(repliesStart(250), { around: 250 });
  assert.deepEqual(repliesStart(1), { around: 1 });
  assert.deepEqual(repliesStart(null), {});
});

test("only followed threads with something unread mark their message", () => {
  const unread = unreadReplies(
    pages([
      thread("m1", "c1", { unreadCount: 3 }),
      thread("m2", "c1"),
      thread("m3", "c1", { following: false, unreadCount: 2 }),
    ]),
    "c1",
  );
  assert.deepEqual([...unread], [["m1", 3]]);
});

test("the unread threads of all pages count, wherever they are", () => {
  const unread = unreadReplies(
    pages(
      [thread("m1", "c1"), thread("m2", "c1", { unreadCount: 1 })],
      [thread("m3", "c1")],
      [thread("m4", "c1", { unreadCount: 7 })],
    ),
    "c1",
  );
  assert.deepEqual(
    [...unread],
    [
      ["m2", 1],
      ["m4", 7],
    ],
  );
});

test("without pages nothing is marked", () => {
  assert.equal(unreadReplies([], "c1").size, 0);
  assert.equal(unreadReplies(pages([]), "c1").size, 0);
});

test("threads of other conversations are left out: a server that ignores the filter returns them too", () => {
  const unread = unreadReplies(
    pages([thread("m1", "c1", { unreadCount: 2 }), thread("m9", "c2", { unreadCount: 5 })]),
    "c1",
  );
  assert.deepEqual([...unread], [["m1", 2]]);
});
