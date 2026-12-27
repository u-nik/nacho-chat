import assert from "node:assert/strict";
import test from "node:test";
import {
  activityEntries,
  activityFilter,
  activityQuery,
  isNewReaction,
  rowAfterKey,
  showsReactions,
  visitDue,
  visitedAt,
  wasAltered,
  withActivityMessage,
  withVisit,
} from "../../src/lib/activity.ts";

function message(id, revision = 0, more = {}) {
  const author = { id: "m1", name: "Mia" };
  return { id, revision, author, editedAt: null, deletedAt: null, body: id, reactions: [], ...more };
}

function entry(id, kind = "mention", at = "2026-12-25T10:00:00Z") {
  return { kind, at, unread: false, message: message(id), reactions: null };
}

function pages(visited, ...items) {
  return { pages: items.map((page) => ({ items: page, nextCursor: null, visitedAt: visited })), pageParams: [null] };
}

const ids = (list) => list?.pages.map((page) => page.items.map((item) => item.message.id));

test("a tab asks for its kind, all of them for none", () => {
  assert.deepEqual(activityQuery(activityFilter("all", false)), {});
  assert.deepEqual(activityQuery(activityFilter("mentions", false)), { kind: ["mention"] });
  assert.deepEqual(activityQuery(activityFilter("threads", true)), { kind: ["thread"], unread: true });
  assert.deepEqual(activityQuery(activityFilter("all", true)), { unread: true });
});

test("reactions have no read state: the switch does not apply to them", () => {
  assert.deepEqual(activityFilter("reactions", true), { tab: "reactions", unread: false });
  assert.deepEqual(activityQuery(activityFilter("reactions", true)), { kind: ["reaction"] });
});

test("only a list with the reactions in it shows them to the person", () => {
  assert.equal(showsReactions(activityFilter("all", false)), true);
  assert.equal(showsReactions(activityFilter("reactions", true)), true);
  assert.equal(showsReactions(activityFilter("all", true)), false);
  assert.equal(showsReactions(activityFilter("mentions", false)), false);
});

test("a message that a reload brought to the front is listed once", () => {
  const moved = entry("a", "reaction", "2026-12-25T11:00:00Z");
  const list = pages(null, [moved, entry("b")], [entry("a", "reaction"), entry("c")]);
  assert.deepEqual(
    activityEntries(list).map((item) => [item.message.id, item.at]),
    [
      ["a", "2026-12-25T11:00:00Z"],
      ["b", "2026-12-25T10:00:00Z"],
      ["c", "2026-12-25T10:00:00Z"],
    ],
  );
});

test("a reaction after the last visit is new, a notification never is", () => {
  const reaction = entry("a", "reaction", "2026-12-25T10:00:00.5Z");
  assert.equal(isNewReaction(reaction, null), true);
  assert.equal(isNewReaction(reaction, "2026-12-25T10:00:00Z"), true);
  assert.equal(isNewReaction(reaction, "2026-12-25T10:00:00.5Z"), false);
  assert.equal(isNewReaction(reaction, "2026-12-25T10:00:01Z"), false);
  assert.equal(isNewReaction(entry("a", "mention"), null), false);
});

test("two moments within a millisecond are told apart, whatever zeros the server leaves out", () => {
  const at = (time) => entry("a", "reaction", time);
  assert.equal(isNewReaction(at("2026-12-25T10:00:00.038366Z"), "2026-12-25T10:00:00.038Z"), true);
  assert.equal(isNewReaction(at("2026-12-25T10:00:00.038Z"), "2026-12-25T10:00:00.038366Z"), false);
  assert.equal(isNewReaction(at("2026-12-25T10:00:00.038366Z"), "2026-12-25T10:00:00.0384Z"), false);
  assert.equal(isNewReaction(at("2026-12-25T10:00:00.0380Z"), "2026-12-25T10:00:00.038Z"), false);
});

test("the visit reaches up to the latest entry, until the server knows it", () => {
  const list = pages("2026-12-25T09:00:00Z", [entry("a"), entry("b", "reaction", "2026-12-25T08:00:00Z")]);
  assert.equal(visitDue(list), "2026-12-25T10:00:00Z");
  const seen = withVisit(list, "2026-12-25T10:00:00Z");
  assert.equal(visitedAt(seen), "2026-12-25T10:00:00Z");
  assert.equal(visitDue(seen), null);
  // An answer that was overtaken does not set it back.
  assert.equal(visitedAt(withVisit(seen, "2026-12-25T09:30:00Z")), "2026-12-25T10:00:00Z");
  assert.equal(visitDue(pages(null, [entry("a")])), "2026-12-25T10:00:00Z");
  assert.equal(visitDue(pages(null, [])), null);
  assert.equal(withVisit(undefined, "2026-12-25T10:00:00Z"), undefined);
});

test("a changed message shows as it is now, a deleted one goes", () => {
  const list = pages(null, [entry("a"), entry("b")], [entry("c")]);
  const edited = withActivityMessage(list, message("c", 1, { body: "new" }));
  assert.equal(edited.pages[1].items[0].message.body, "new");
  assert.equal(edited.pages[1].items[0].kind, "mention");
  assert.deepEqual(ids(withActivityMessage(list, message("b", 1, { deletedAt: "2026-12-25T10:00:00Z" }))), [
    ["a"],
    ["c"],
  ]);
  // An older state arrives late.
  assert.equal(withActivityMessage(edited, message("c", 0, { body: "old" })).pages[1].items[0].message.body, "new");
  assert.equal(withActivityMessage(list, message("x", 1)), list);
  assert.equal(withActivityMessage(undefined, message("a", 1)), undefined);
});

test("the arrow keys lead from row to row and stop at the ends", () => {
  assert.equal(rowAfterKey("ArrowDown", 0, 3), 1);
  assert.equal(rowAfterKey("ArrowDown", 2, 3), null);
  assert.equal(rowAfterKey("ArrowUp", 2, 3), 1);
  assert.equal(rowAfterKey("ArrowUp", 0, 3), null);
  assert.equal(rowAfterKey("Home", 2, 3), 0);
  assert.equal(rowAfterKey("End", 0, 3), 2);
  assert.equal(rowAfterKey("Enter", 1, 3), null);
});

test("only an edit or a deletion takes a mention away, not a reaction or a reply", () => {
  const early = "2026-12-25T09:00:00Z";
  const late = "2026-12-25T10:00:00Z";
  const thread = { lastReplyAt: late };
  assert.equal(wasAltered(message("a", 2), message("a", 1), false), false);
  assert.equal(wasAltered(message("a", 2, { editedAt: late }), message("a", 1), false), true);
  assert.equal(wasAltered(message("a", 2, { deletedAt: late }), message("a", 1), false), true);
  assert.equal(wasAltered(message("a", 2, { editedAt: early }), message("a", 1, { editedAt: early }), false), false);
  assert.equal(wasAltered(message("a", 2, { editedAt: early }), null, true), false, "a reaction to an edited message");
  assert.equal(wasAltered(message("a", 2, { editedAt: early }), message("a", 1, { editedAt: early }), true), false);
  assert.equal(wasAltered(message("a", 3, { editedAt: late }), message("a", 1), true), true, "the edit came with it");
  // Of a message the client does not know: the later of the two is what happened.
  assert.equal(wasAltered(message("a", 2), null, false), false);
  assert.equal(wasAltered(message("a", 2, { editedAt: late }), null, false), true);
  assert.equal(wasAltered(message("a", 2, { deletedAt: late }), null, false), true);
  assert.equal(wasAltered(message("a", 2, { editedAt: early, thread }), null, false), false, "a reply in its thread");
  assert.equal(wasAltered(message("a", 2, { editedAt: late, thread: { lastReplyAt: early } }), null, false), true);
});
