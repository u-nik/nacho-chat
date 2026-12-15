import assert from "node:assert/strict";
import test from "node:test";
import { pinCountOf, pinOf, unpinnedSince, withoutPin, withPinnedMessage } from "../../src/lib/pins.ts";

const ADA = { id: "m-ada", name: "Ada", avatarUrl: null, status: "active" };
const PIN = { by: ADA, at: "2030-03-05T12:20:00Z" };

function message(id, overrides = {}) {
  return {
    id,
    conversationId: "c1",
    seq: 1,
    author: ADA,
    body: `Text ${id}`,
    reactions: [],
    revision: 2,
    editedAt: null,
    deletedAt: null,
    pinned: PIN,
    ...overrides,
  };
}

function list(...pages) {
  return {
    pages: pages.map((items, index) => ({ items, nextCursor: index < pages.length - 1 ? `p${index}` : null })),
    pageParams: [],
  };
}

test("a message names who pinned it; without the field from an older server it is not pinned", () => {
  assert.equal(pinOf(message("n1")), PIN);
  assert.equal(pinOf(message("n1", { pinned: null })), null);
  assert.equal(pinOf({}), null);
});

test("unpinning takes the pin off once; a message without one stays the same object", () => {
  const pinnedMessage = message("n1");
  const unpinned = withoutPin(pinnedMessage);
  assert.equal(unpinned.pinned, null);
  assert.equal(unpinned.revision, pinnedMessage.revision);
  assert.equal(withoutPin(unpinned), unpinned);
  const old = message("n2", { pinned: undefined });
  assert.equal(withoutPin(old), old);
});

test("a conversation names its members how many pins it has; an older server names no number", () => {
  assert.equal(pinCountOf({ membership: { pinCount: 4 } }), 4);
  assert.equal(pinCountOf({ membership: { pinCount: 0 } }), 0);
  assert.equal(pinCountOf({ membership: {} }), null);
  assert.equal(pinCountOf({ membership: null }), null);
});

test("an edited message in the list of pins is replaced by its newer state, on whichever page it is", () => {
  const before = list([message("n1"), message("n2")], [message("n3")]);
  const edited = message("n3", { body: "Neu", revision: 3, editedAt: "2030-03-05T12:30:00Z" });
  const after = withPinnedMessage(before, edited);
  assert.equal(after.pages[1].items[0].body, "Neu");
  assert.deepEqual(after.pages[0].items, before.pages[0].items);
  // An older state does not overwrite a newer one.
  assert.equal(withPinnedMessage(after, message("n3", { revision: 2 })).pages[1].items[0].body, "Neu");
});

test("a message that is no longer pinned or deleted leaves the list; one it does not hold changes nothing", () => {
  const before = list([message("n1"), message("n2")]);
  const unpinned = withPinnedMessage(before, message("n1", { pinned: null, revision: 3 }));
  assert.deepEqual(
    unpinned.pages[0].items.map((entry) => entry.id),
    ["n2"],
  );
  const deleted = withPinnedMessage(
    before,
    message("n2", { body: "", deletedAt: "2030-03-05T12:40:00Z", pinned: null, revision: 3 }),
  );
  assert.deepEqual(
    deleted.pages[0].items.map((entry) => entry.id),
    ["n1"],
  );
  assert.equal(withPinnedMessage(before, message("n9", { revision: 5 })), before);
  assert.equal(withPinnedMessage(undefined, message("n1")), undefined);
  // An older state that was not pinned yet does not take a pin away.
  assert.equal(withPinnedMessage(before, message("n1", { pinned: null, revision: 1 })).pages[0].items.length, 2);
});

test("a message from an older server names no pin and counts as not pinned: it leaves the list", () => {
  const before = list([message("n1"), message("n2")]);
  const after = withPinnedMessage(before, message("n1", { pinned: undefined, body: "Neu", revision: 3 }));
  assert.deepEqual(
    after.pages[0].items.map((entry) => entry.id),
    ["n2"],
  );
});

test("after unpinning, the pin comes off only if nothing newer about the message arrived meanwhile", () => {
  const sent = message("n1", { revision: 4 });
  assert.equal(unpinnedSince(sent, 4).pinned, null);
  // Somebody pinned it again, or another change arrived: the newer state stays.
  const again = message("n1", { revision: 6 });
  assert.equal(unpinnedSince(again, 4), again);
  // Unknown before the request: nothing to compare with, nothing is taken off.
  assert.equal(unpinnedSince(sent, undefined), sent);
});
