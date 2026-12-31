import assert from "node:assert/strict";
import test from "node:test";
import { HISTORY_PAGE_SIZE, HISTORY_PAGES_MAX } from "../../src/constants/chat.ts";
import {
  aroundBefore,
  aroundParam,
  arrivedSince,
  coversSeq,
  findMessage,
  HISTORY_WINDOW,
  hasOlder,
  historyBounds,
  historyEntry,
  historyMessages,
  historyRows,
  isEditable,
  isLastContent,
  lastAuthor,
  latestPage,
  messageToEdit,
  newerMessage,
  newerParam,
  olderParam,
  openingRow,
  openingSeq,
  placeMessage,
  prependOf,
  reachesEnd,
  resizedByTrim,
  startParam,
  summarize,
  threadEntry,
  withoutFile,
  withRepliedMessage,
} from "../../src/lib/messages.ts";
import { queued } from "../../src/lib/outbox.ts";
import { withOwnChange } from "../../src/lib/reactions.ts";
import { standing } from "./support/standing.mjs";

const ADA = { id: "m-ada", name: "Ada", status: "active" };
const BEN = { id: "m-ben", name: "Ben", status: "active" };
// Noon UTC is the same calendar day in every time zone the tests run in.
const NOON = Date.parse("2030-03-05T12:00:00Z");
const MINUTE = 60_000;

function at(minutes) {
  return new Date(NOON + minutes * MINUTE).toISOString();
}

function message(seq, overrides = {}) {
  return {
    id: `id-${seq}`,
    conversationId: "c1",
    seq,
    clientId: `client-${seq}`,
    author: ADA,
    kind: "text",
    body: `Nachricht ${seq}`,
    mentions: [],
    mentionsAll: false,
    reactions: [],
    threadRootId: null,
    thread: null,
    revision: 1,
    editedAt: null,
    deletedAt: null,
    createdAt: at(0),
    permalink: `https://app.example/m/id-${seq}`,
    ...overrides,
  };
}

// A window made of pages; a number stands for the message with that sequence number.
function history(...pages) {
  return {
    pages: pages.map((items) => ({
      items: items.map((entry) => (typeof entry === "number" ? message(entry) : entry)),
    })),
    pageParams: pages.map(() => ({})),
  };
}

function seqs(data) {
  return data.pages.map((page) => page.items.map((entry) => entry.seq));
}

test("the messages of the window are strictly ordered by seq, each once", () => {
  const messages = historyMessages(history([3, 4], [4, 5], [1, 2]));
  assert.deepEqual(
    messages.map((entry) => entry.seq),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(historyMessages(undefined), []);
});

test("the bounds of the window span all pages; without messages there are none", () => {
  assert.deepEqual(historyBounds(history([3, 4], [5]).pages), { first: 3, last: 5 });
  assert.equal(historyBounds(history([]).pages), null);
});

test("the window around a message has it in the middle; near the end it is the end", () => {
  const half = Math.floor(HISTORY_PAGE_SIZE / 2);
  assert.deepEqual(aroundParam(100, 500), { before: 100 + half + 1 });
  // The bound itself does not depend on where the end was a moment ago: a page asked for by it holds the message
  // however much is added before the answer.
  assert.equal(aroundBefore(100), 100 + half + 1);
  assert.equal(aroundBefore(500), 500 + half + 1);
  // The newest messages come without a parameter; that way the window is attached to the end right away.
  assert.deepEqual(aroundParam(500 - half, 500), {});
  assert.deepEqual(aroundParam(500, 500), {});
});

test("the history starts at the linked message, otherwise at the first unread one, otherwise at the end", () => {
  const read = { lastSeq: 500, membership: { lastReadSeq: 500, unreadCount: 0 } };
  const unread = { lastSeq: 500, membership: { lastReadSeq: 99, unreadCount: 401 } };
  assert.deepEqual(startParam(read, null), {});
  assert.deepEqual(startParam(unread, null), aroundParam(100, 500));
  assert.deepEqual(startParam(unread, 300), aroundParam(300, 500));
  assert.deepEqual(startParam({ lastSeq: 500, membership: null }, null), {});
  assert.equal(openingSeq(read), 500);
  assert.equal(openingSeq(unread), 100);
  assert.equal(openingSeq({ lastSeq: 0, membership: { lastReadSeq: 0, unreadCount: 0 } }), 0);
});

test("upward the window loads up to the first message, downward it asks after its end", () => {
  assert.deepEqual(olderParam(history([51, 52], [53]).pages), { before: 51 });
  assert.equal(olderParam(history([1, 2]).pages), undefined);
  assert.equal(olderParam(history([]).pages), undefined);
  assert.deepEqual(newerParam(history([51, 52], [53]).pages), { after: 53 });
  assert.deepEqual(newerParam(history([]).pages), { after: 0 });
});

test("a window pages with the limit and the cursors of what is loaded", () => {
  const { pages } = history([51, 52], [53]);
  assert.equal(HISTORY_WINDOW.maxPages, HISTORY_PAGES_MAX);
  assert.deepEqual(HISTORY_WINDOW.getPreviousPageParam(pages[0], pages), { before: 51 });
  assert.deepEqual(HISTORY_WINDOW.getNextPageParam(pages[1], pages), { after: 53 });
  // At the first message there is nothing older to load.
  const start = history([1, 2]).pages;
  assert.equal(HISTORY_WINDOW.getPreviousPageParam(start[0], start), undefined);
});

test("of a window nobody shows, the newest messages stay as one page", () => {
  const numbers = (from, count) => Array.from({ length: count }, (_, index) => from + index);
  // One page that is no longer than a page stays what it is.
  const short = history([7, 8, 9]);
  assert.equal(latestPage(short), short);
  const full = history(numbers(1, HISTORY_PAGE_SIZE));
  assert.equal(latestPage(full), full);

  // Several pages: the newest messages across them, as many as a page holds, fetched like the end.
  const several = history(numbers(1, HISTORY_PAGE_SIZE), numbers(HISTORY_PAGE_SIZE + 1, HISTORY_PAGE_SIZE), [
    2 * HISTORY_PAGE_SIZE + 1,
    2 * HISTORY_PAGE_SIZE + 2,
  ]);
  several.pageParams = [{ before: HISTORY_PAGE_SIZE + 1 }, {}, { after: 2 * HISTORY_PAGE_SIZE }];
  const kept = latestPage(several);
  assert.deepEqual(seqs(kept), [numbers(HISTORY_PAGE_SIZE + 3, HISTORY_PAGE_SIZE)]);
  assert.deepEqual(kept.pageParams, [{}]);
  assert.equal(several.pages.length, 3, "the window itself is left as it was");

  // One page that grew with what arrived: its end.
  const grown = history(numbers(1, 3 * HISTORY_PAGE_SIZE));
  assert.deepEqual(seqs(latestPage(grown)), [numbers(2 * HISTORY_PAGE_SIZE + 1, HISTORY_PAGE_SIZE)]);
  // An empty page at the end says that nothing follows; the messages before it stay.
  assert.deepEqual(seqs(latestPage(history([4, 5], []))), [[4, 5]]);
});

test("the window contains a position if it lies between its bounds", () => {
  const data = history([10, 11], [12]);
  assert.equal(coversSeq(data, 10), true);
  assert.equal(coversSeq(data, 12), true);
  assert.equal(coversSeq(data, 9), false);
  assert.equal(coversSeq(data, 13), false);
  assert.equal(coversSeq(undefined, 0), false);
  // An empty history is complete as long as the conversation is empty.
  assert.equal(coversSeq(history([]), 0), true);
  assert.equal(coversSeq(history([]), 1), false);
  // Where retention has removed everything, nothing is missing either, up to the next message.
  assert.equal(coversSeq(history([]), 7, 7), true);
  assert.equal(coversSeq(history([]), 8, 7), false);
  assert.equal(coversSeq(data, 9, 9), false);
});

test("a message is found by its ID, name and picture by the member's last message", () => {
  const data = history([1, message(2, { author: { ...BEN, name: "Ben alt" } })], [message(3, { author: BEN }), 4]);
  assert.equal(findMessage(data, "id-3")?.seq, 3);
  assert.equal(findMessage(data, "fremd"), null);
  assert.equal(findMessage(undefined, "id-3"), null);
  assert.equal(lastAuthor(historyMessages(data), BEN.id), BEN);
  assert.equal(lastAuthor(historyMessages(data), "m-cy"), null);
});

const AS_ADA = standing("member", {}, ADA.id);

function editRows(messages, outgoing = []) {
  return historyRows(messages, outgoing, { unreadAfterSeq: null, ownMemberId: ADA.id });
}

test("one's own message can be edited, except a deleted one, one that deletes itself and the entry of a call", () => {
  assert.equal(isEditable(AS_ADA, message(1)), true);
  assert.equal(isEditable(AS_ADA, message(1, { kind: "action" })), true);
  assert.equal(isEditable(AS_ADA, message(1, { author: BEN })), false);
  assert.equal(isEditable(standing("owner", {}, ADA.id), message(1, { author: BEN })), false);
  assert.equal(isEditable(AS_ADA, message(1, { deletedAt: at(1) })), false);
  assert.equal(isEditable(AS_ADA, message(1, { kind: "call" })), false);
  assert.equal(
    isEditable(AS_ADA, message(1, { body: "", selfDeleting: { readableSeconds: 60, endsAt: at(9) } })),
    false,
  );
});

test("arrow up opens the person's latest message that can be edited", () => {
  const rows = editRows([
    message(1),
    message(2),
    message(3, { deletedAt: at(1) }),
    message(4, { kind: "call" }),
    message(5, { author: BEN }),
  ]);
  assert.equal(messageToEdit(rows, AS_ADA, null)?.seq, 2);
  assert.equal(messageToEdit(editRows([message(1, { author: BEN })]), AS_ADA, null), null);
  assert.equal(messageToEdit([], AS_ADA, null), null);
});

test("arrow up leads back to an edit that is open, as long as its message can be edited", () => {
  const rows = editRows([message(1), message(2, { deletedAt: at(1) }), message(3)]);
  assert.equal(messageToEdit(rows, AS_ADA, "id-1")?.seq, 1);
  assert.equal(messageToEdit(rows, AS_ADA, "id-2")?.seq, 3);
  // Its message is not loaded: nothing opens in its place, which would discard what was typed there.
  assert.equal(messageToEdit(rows, AS_ADA, "id-9"), null);
});

test("arrow up waits for a message on its way instead of opening the one before it; a failed one does not count", () => {
  const [entry] = queued([], "client-9", "unterwegs", new Date(NOON));
  assert.equal(messageToEdit(editRows([message(1)], [entry]), AS_ADA, null), null);
  assert.equal(messageToEdit(editRows([message(1)], [entry]), AS_ADA, "id-1")?.seq, 1);
  assert.equal(messageToEdit(editRows([message(1)], [{ ...entry, status: "failed" }]), AS_ADA, null)?.seq, 1);
});

test("a message that continues the end is appended to the last page", () => {
  const before = history([1, 2], [3]);
  const { history: after, reload } = placeMessage(before, message(4), 3);
  assert.equal(reload, false);
  assert.deepEqual(seqs(after), [
    [1, 2],
    [3, 4],
  ]);
  assert.deepEqual(seqs(before), [[1, 2], [3]], "the old state stays untouched");
});

test("the response and the event of the same message do not produce a duplicate", () => {
  const sent = message(4);
  const once = placeMessage(history([1, 2, 3]), sent, 3).history;
  const twice = placeMessage(once, { ...sent }, 4);
  assert.equal(twice.reload, false);
  assert.deepEqual(seqs(twice.history), [[1, 2, 3, 4]]);
});

test("an edit replaces the message in place; the later one applies, deleted stays deleted", () => {
  const before = history([1, 2], [3]);
  const edited = message(2, { body: "neu", editedAt: at(5) });
  const after = placeMessage(before, edited, 3);
  assert.equal(after.reload, false);
  assert.equal(after.history.pages[0].items[1].body, "neu");
  assert.deepEqual(seqs(after.history), [[1, 2], [3]]);

  // The response to the earlier edit arrives after the event of the later one.
  const earlier = message(2, { body: "dazwischen", editedAt: at(4) });
  assert.equal(placeMessage(after.history, earlier, 3).history.pages[0].items[1].body, "neu");
  const later = message(2, { body: "noch neuer", editedAt: at(6) });
  assert.equal(placeMessage(after.history, later, 3).history.pages[0].items[1].body, "noch neuer");

  const deleted = message(2, { body: "", deletedAt: at(7) });
  const gone = placeMessage(after.history, deleted, 3).history;
  assert.equal(gone.pages[0].items[1].deletedAt, at(7));
  assert.equal(placeMessage(gone, later, 3).history.pages[0].items[1].deletedAt, at(7));
});

test("of two revisions of a message the higher one applies, in whatever order they arrive", () => {
  const second = message(2, { body: "zweite", revision: 2, editedAt: at(5) });
  const third = message(2, { body: "dritte", revision: 3, editedAt: at(4) });
  assert.equal(newerMessage(second, third), third);
  assert.equal(newerMessage(third, second), third, "the later time of the older revision does not count");
  // A reaction or a new reply changes neither text nor time: only the revision says what is newer.
  const reacted = message(2, { revision: 4, reactions: [{ emoji: "👍", count: 1, reacted: true }] });
  assert.equal(newerMessage(third, reacted), reacted);
  assert.equal(newerMessage(reacted, third), reacted);
  const deleted = message(2, { body: "", revision: 5, deletedAt: at(9) });
  assert.equal(newerMessage(deleted, reacted), deleted);
});

test("a changed message leaves the status of its author as it is shown", () => {
  const status = { emoji: "🌴", text: "On vacation", expiresAt: null };
  const by = (customStatus) => ({ ...message(2).author, ...(customStatus === undefined ? {} : { customStatus }) });
  const known = message(2, { revision: 2, author: by(status) });
  // The event leaves it out once the author has left the conversation.
  const heard = newerMessage(known, message(2, { revision: 3, body: "neu", author: by(undefined) }));
  assert.equal(heard.body, "neu");
  assert.deepEqual(heard.author, known.author);
  // Written before the status was cleared, it arrives afterwards.
  const cleared = newerMessage(message(2, { revision: 2 }), message(2, { revision: 3, author: by(status) }));
  assert.equal("customStatus" in cleared.author, false);
  const same = message(2, { revision: 3, author: by({ ...status }) });
  assert.equal(newerMessage(known, same), same);
});

test("whether one reacted oneself stays when an event leaves it open", () => {
  const known = message(2, {
    revision: 2,
    reactions: [
      { emoji: "👍", count: 2, reacted: true },
      { emoji: "🎉", count: 1, reacted: false },
    ],
  });
  // The event goes to everyone and names only the counts.
  const heard = message(2, {
    revision: 3,
    reactions: [
      { emoji: "👍", count: 3 },
      { emoji: "🎉", count: 1 },
      { emoji: "👀", count: 1 },
    ],
  });
  assert.deepEqual(newerMessage(known, heard).reactions, [
    { emoji: "👍", count: 3, reacted: true },
    { emoji: "🎉", count: 1, reacted: false },
    { emoji: "👀", count: 1, reacted: false },
  ]);
  // The server's response says it itself and applies as it is.
  const answered = message(2, { revision: 3, reactions: [{ emoji: "👍", count: 3, reacted: false }] });
  assert.equal(newerMessage(known, answered), answered);
  // The same revision again as an event takes nothing away from the response.
  const again = message(2, { revision: 3, reactions: [{ emoji: "👍", count: 3 }] });
  assert.deepEqual(newerMessage(answered, again).reactions, [{ emoji: "👍", count: 3, reacted: false }]);
  // The message may carry the emoji under its other spelling by now: it is still the same reaction.
  const plain = message(2, { revision: 2, reactions: [{ emoji: "\u2764", count: 1, reacted: true }] });
  const picture = message(2, { revision: 3, reactions: [{ emoji: "\u2764\uFE0F", count: 2 }] });
  assert.deepEqual(newerMessage(plain, picture).reactions, [{ emoji: "\u2764\uFE0F", count: 2, reacted: true }]);
  // A server of the previous release lists both spellings: each entry keeps its own value.
  const both = message(2, {
    revision: 2,
    reactions: [
      { emoji: "\u2764", count: 1, reacted: true },
      { emoji: "\u2764\uFE0F", count: 1, reacted: false },
    ],
  });
  const bothHeard = message(2, {
    revision: 3,
    reactions: [
      { emoji: "\u2764", count: 2 },
      { emoji: "\u2764\uFE0F", count: 1 },
    ],
  });
  assert.deepEqual(newerMessage(both, bothHeard).reactions, [
    { emoji: "\u2764", count: 2, reacted: true },
    { emoji: "\u2764\uFE0F", count: 1, reacted: false },
  ]);
  // A server of this release then merges them into one entry: the own reaction counts under whichever spelling it was.
  for (const merged of ["\u2764", "\u2764\uFE0F"]) {
    const one = message(2, { revision: 3, reactions: [{ emoji: merged, count: 2 }] });
    assert.deepEqual(newerMessage(both, one).reactions, [{ emoji: merged, count: 2, reacted: true }]);
  }
  const others = message(2, {
    revision: 2,
    reactions: [
      { emoji: "\u2764", count: 1, reacted: false },
      { emoji: "\u2764\uFE0F", count: 1, reacted: false },
    ],
  });
  const othersMerged = message(2, { revision: 3, reactions: [{ emoji: "\u2764\uFE0F", count: 2 }] });
  assert.deepEqual(newerMessage(others, othersMerged).reactions, [{ emoji: "\u2764\uFE0F", count: 2, reacted: false }]);
});

test("a gap after the end reloads the history instead of appending the message", () => {
  const before = history([1, 2, 3]);
  const placed = placeMessage(before, message(5), 3);
  assert.equal(placed.reload, true);
  assert.equal(placed.history, before);
  // Without knowledge of the conversation the same applies.
  assert.equal(placeMessage(before, message(5), null).reload, true);
});

test("if the window did not end at the end before, paging loads more and nothing reloads", () => {
  const before = history([1, 2, 3]);
  const placed = placeMessage(before, message(9), 8);
  assert.equal(placed.reload, false);
  assert.equal(placed.history, before);
});

test("what lies before the window does not change it; something unknown in the middle reloads it", () => {
  const before = history([10, 11, 12]);
  const older = placeMessage(before, message(4, { body: "bearbeitet", editedAt: at(1) }), 12);
  assert.equal(older.reload, false);
  assert.equal(older.history, before);
  const stranger = placeMessage(before, message(11, { id: "andere" }), 12);
  assert.equal(stranger.reload, true);
  assert.equal(stranger.history, before);
});

test("an empty history accepts only the first message, one not loaded accepts none", () => {
  const first = placeMessage(history([]), message(1), 0);
  assert.equal(first.reload, false);
  assert.deepEqual(seqs(first.history), [[1]]);
  assert.equal(placeMessage(history([]), message(2), 0).reload, true);
  assert.deepEqual(placeMessage(undefined, message(1), 0), { history: undefined, reload: false });
});

test("before the first number nothing comes, nor before a page the server had no more for", () => {
  assert.equal(hasOlder(history([1, 2])), false);
  assert.equal(hasOlder(history([5, 6])), true);
  // Retention removed what was before 5 (3.35): the page came back with room left.
  const start = history([5, 6]);
  start.pages[0].start = true;
  assert.equal(hasOlder(start), false);
  assert.equal(hasOlder(history([], [5, 6])), false);
  assert.equal(hasOlder(history([])), false);
});

test("the section reaches the end with the last number or, after retention, if it was fetched from there", () => {
  assert.equal(reachesEnd(history([4, 5]), 5), true);
  assert.equal(reachesEnd(history([4, 5]), 6), false);
  assert.equal(reachesEnd(history([4, 5], []), 6), true);
  assert.equal(reachesEnd(history([]), 0), true);
  assert.equal(reachesEnd(history([]), 6), false);
  // Everything up to 6 is gone.
  assert.equal(reachesEnd(history([]), 6, 6), true);
  assert.equal(reachesEnd({ ...history([]), pageParams: [{ before: 4 }] }, 6, 6), false);
  assert.equal(reachesEnd(history([]), 7, 6), false);
});

test("a message connects to a history that retention has emptied, and to one whose newest message is gone", () => {
  const emptied = placeMessage(history([]), message(7), 6, 6);
  assert.equal(emptied.reload, false);
  assert.deepEqual(seqs(emptied.history), [[7]]);
  // Without knowing that, or with a message in between, only a new fetch says what is there.
  assert.equal(placeMessage(history([]), message(7), 6).reload, true);
  assert.equal(placeMessage(history([]), message(8), 6, 6).reload, true);
  // Only the placeholder of an old thread is left.
  const placeholder = placeMessage(history([message(2, { deletedAt: at(0) })]), message(7), 6, 6);
  assert.deepEqual(seqs(placeholder.history), [[2, 7]]);
});

test("the newest messages as one page keep that nothing comes before them", () => {
  const whole = history([5, 6], [7]);
  whole.pages[0].start = true;
  assert.equal(hasOlder(latestPage(whole)), false);
  const long = history(
    Array.from({ length: HISTORY_PAGE_SIZE }, (_value, index) => index + 5),
    [HISTORY_PAGE_SIZE + 5],
  );
  long.pages[0].start = true;
  assert.equal(hasOlder(latestPage(long)), true);
});

function flags(rows) {
  return rows.map((row) => `${row.startsDay ? "T" : "-"}${row.grouped ? "G" : "-"}${row.startsUnread ? "N" : "-"}`);
}

const OPTIONS = { unreadAfterSeq: null, ownMemberId: BEN.id };

test("the date is above the first message of each day", () => {
  const rows = historyRows(
    [message(1), message(2, { createdAt: at(1) }), message(3, { createdAt: at(24 * 60) })],
    [],
    OPTIONS,
  );
  assert.deepEqual(flags(rows), ["T--", "-G-", "T--"]);
});

test("consecutive messages from the same person share one header as long as they follow closely", () => {
  const rows = historyRows(
    [
      message(1),
      message(2, { createdAt: at(4) }),
      message(3, { createdAt: at(9) }),
      message(4, { createdAt: at(10), author: BEN }),
      message(5, { createdAt: at(11), author: BEN }),
    ],
    [],
    OPTIONS,
  );
  // The third follows five minutes after the second: that is no longer close.
  assert.deepEqual(flags(rows), ["T--", "-G-", "---", "---", "-G-"]);
});

test("a message of a webhook with another label than the one before gets a header of its own", () => {
  const ci = { name: "CI", emoji: "🚀" };
  const rows = historyRows(
    [
      message(1),
      message(2, { createdAt: at(1), label: ci }),
      message(3, { createdAt: at(2), label: { ...ci } }),
      message(4, { createdAt: at(3), label: { name: "CI" } }),
      message(5, { createdAt: at(4), label: null }),
      message(6, { createdAt: at(5) }),
    ],
    [],
    OPTIONS,
  );
  // The same label again shares the header; a message of a pod of the previous release has none, like null.
  assert.deepEqual(flags(rows), ["T--", "---", "-G-", "---", "---", "-G-"]);
});

test("what an application wrote for the person gets a header of its own, so that the mark shows", () => {
  const rows = historyRows(
    [
      message(1),
      message(2, { createdAt: at(1), via: "Claude" }),
      message(3, { createdAt: at(2), via: "Claude" }),
      message(4, { createdAt: at(3), via: "Another" }),
      message(5, { createdAt: at(4), via: null }),
      message(6, { createdAt: at(5) }),
    ],
    [],
    OPTIONS,
  );
  assert.deepEqual(flags(rows), ["T--", "---", "-G-", "---", "---", "-G-"]);
});

test("a deleted message breaks the group", () => {
  const rows = historyRows(
    [message(1), message(2, { createdAt: at(1), body: "", deletedAt: at(2) }), message(3, { createdAt: at(2) })],
    [],
    OPTIONS,
  );
  assert.deepEqual(flags(rows), ["T--", "---", "---"]);
});

test("the new-messages divider is placed before the first unread message and starts its own header", () => {
  const messages = [message(1), message(2, { createdAt: at(1) }), message(3, { createdAt: at(2) })];
  assert.deepEqual(flags(historyRows(messages, [], { ...OPTIONS, unreadAfterSeq: 1 })), ["T--", "--N", "-G-"]);
  // Everything read: the next message would be the first unread one, but it is not there.
  assert.deepEqual(flags(historyRows(messages, [], { ...OPTIONS, unreadAfterSeq: 3 })), ["T--", "-G-", "-G-"]);
  assert.deepEqual(flags(historyRows(messages, [], { ...OPTIONS, unreadAfterSeq: 0 })), ["T-N", "-G-", "-G-"]);
});

test("the new-messages divider also stands behind a gap that retention left", () => {
  const messages = [message(2), message(6, { createdAt: at(1) }), message(7, { createdAt: at(2) })];
  assert.deepEqual(flags(historyRows(messages, [], { ...OPTIONS, unreadAfterSeq: 4 })), ["T--", "--N", "-G-"]);
  // What is loaded begins later than the first unread message: the divider stands before what is not loaded.
  assert.deepEqual(flags(historyRows(messages.slice(1), [], { ...OPTIONS, unreadAfterSeq: 4 })), ["T--", "-G-"]);
});

test("what is not sent yet is at the end; the own row stays the same once it is confirmed", () => {
  const outgoing = { clientId: "neu", body: "unterwegs", createdAt: at(2), status: "sending", error: null };
  const own = message(2, { author: BEN, createdAt: at(1) });
  const rows = historyRows([message(1), own], [outgoing], OPTIONS);
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["message", "message", "outgoing"],
  );
  assert.deepEqual(
    rows.map((row) => row.key),
    ["id-1", "own:client-2", "own:neu"],
  );
  assert.equal(rows[2].grouped, true, "it follows closely on the own message before it");

  const confirmed = message(3, { author: BEN, clientId: "neu", createdAt: at(2) });
  assert.equal(historyRows([message(1), own, confirmed], [], OPTIONS)[2].key, "own:neu");
});

test("pending messages of a new day get their date", () => {
  const outgoing = { clientId: "neu", body: "morgen", createdAt: at(24 * 60), status: "sending", error: null };
  assert.deepEqual(flags(historyRows([message(1)], [outgoing], OPTIONS)), ["T--", "T--"]);
});

test("the history opens at the linked message, otherwise at the new-messages divider, otherwise at the end", () => {
  const messages = [message(1), message(2), message(3)];
  const unread = historyRows(messages, [], { ...OPTIONS, unreadAfterSeq: 1 });
  assert.deepEqual(openingRow(unread, "id-3"), { index: 2, align: "center" });
  assert.deepEqual(openingRow(unread, null), { index: 1, align: "start" });
  // The linked message is not loaded: as without a link.
  assert.deepEqual(openingRow(unread, "fremd"), { index: 1, align: "start" });
  assert.equal(openingRow(historyRows(messages, [], OPTIONS), null), null);
});

test("loading more at the top counts what came before the old first row and whether that row changes height", () => {
  const loaded = historyRows([message(3), message(4, { createdAt: at(1) })], [], OPTIONS);
  // The same person on the same day: the previous first row loses date and header.
  const same = historyRows([message(1), message(2), message(3), message(4, { createdAt: at(1) })], [], OPTIONS);
  assert.deepEqual(prependOf(loaded[0], same), { count: 2, resized: "id-3" });
  // A different person on the day before: it stays as it is.
  const yesterday = { author: BEN, createdAt: at(-24 * 60) };
  const other = historyRows([message(1, yesterday), message(2, yesterday), ...loaded.map((row) => row.message)], [], {
    ...OPTIONS,
    ownMemberId: "m-niemand",
  });
  assert.deepEqual(prependOf(loaded[0], other), { count: 2, resized: null });
  // Nothing came before it, or the row no longer exists.
  assert.equal(prependOf(loaded[0], loaded), null);
  assert.equal(prependOf(loaded[0], historyRows([message(7)], [], OPTIONS)), null);
  assert.equal(prependOf(null, loaded), null);
});

test("dropping rows at the top tells whether the row that is first now changes height", () => {
  const all = [message(1), message(2), message(3, { createdAt: at(1) }), message(4, { createdAt: at(2) })];
  const loaded = historyRows(all, [], OPTIONS);
  // The same person on the same day: the new first row gains date and header.
  const trimmed = historyRows(all.slice(2), [], OPTIONS);
  assert.equal(resizedByTrim(loaded, trimmed), "id-3");
  // It already started its day and its group: it stays as it is.
  const yesterday = { author: BEN, createdAt: at(-24 * 60) };
  const days = [message(1, yesterday), message(2, yesterday), message(3), message(4, { createdAt: at(1) })];
  const others = { ...OPTIONS, ownMemberId: "m-niemand" };
  assert.equal(resizedByTrim(historyRows(days, [], others), historyRows(days.slice(2), [], others)), null);
  // Nothing was dropped before it, it was not there before, or nothing is left.
  assert.equal(resizedByTrim(loaded, loaded), null);
  assert.equal(resizedByTrim(trimmed, loaded), null);
  assert.equal(resizedByTrim(loaded, historyRows([message(7)], [], OPTIONS)), null);
  assert.equal(resizedByTrim(loaded, []), null);
});

test("only new messages from others that still exist are announced", () => {
  const messages = [message(1), message(2, { author: BEN }), message(3), message(4, { body: "", deletedAt: at(1) })];
  assert.deepEqual(
    arrivedSince(messages, 1, BEN.id).map((entry) => entry.seq),
    [3],
  );
  assert.deepEqual(arrivedSince(messages, 4, BEN.id), []);
});

test("the announcement is one line and ends after the limit", () => {
  assert.equal(summarize("  eins\n\nzwei   drei ", 40), "eins zwei drei");
  assert.equal(summarize("abcdef", 3), "abc…");
  // Counted in characters, not in code units.
  assert.equal(summarize("👍👍👍", 2), "👍👍…");
});

test("a removed file leaves the message with its other files; once it is gone nothing changes", () => {
  const files = [
    { id: "f-1", name: "a.txt" },
    { id: "f-2", name: "b.txt" },
  ];
  const sent = message(1, { attachments: files, reactions: [{ emoji: "👍", count: 1, reacted: true }] });
  const removed = withoutFile(sent, "f-1");
  assert.deepEqual(
    removed.attachments.map((file) => file.id),
    ["f-2"],
  );
  assert.equal(removed.body, sent.body);
  assert.deepEqual(removed.reactions, sent.reactions);
  assert.equal(removed.revision, sent.revision);
  assert.equal(withoutFile(removed, "f-1"), removed);
});

test("a file is the last content of a message only without text and without other files", () => {
  const one = [{ id: "f-1", name: "a.txt" }];
  const two = [...one, { id: "f-2", name: "b.txt" }];
  assert.equal(isLastContent(message(1, { body: "", attachments: one }), "f-1"), true);
  assert.equal(isLastContent(message(1, { body: "", attachments: two }), "f-1"), false);
  assert.equal(isLastContent(message(1, { body: "with words", attachments: one }), "f-1"), false);
});

test("an event about the own reaction under one spelling leaves the mark of the other as it was", () => {
  const plain = "\u2764";
  const picture = "\u2764\uFE0F";
  // A server of the previous release lists both spellings; the picture is the person's, the plain heart someone else's.
  const before = message(2, {
    revision: 2,
    reactions: [
      { emoji: plain, count: 1, reacted: false },
      { emoji: picture, count: 1, reacted: true },
    ],
  });
  // The person takes the picture back there; the event lists only the plain heart.
  const heard = message(2, { revision: 3, reactions: [{ emoji: plain, count: 1 }] });
  const change = { emoji: picture, memberId: "ich", added: false };
  assert.deepEqual(newerMessage(before, withOwnChange(heard, change, "ich", before)).reactions, [
    { emoji: plain, count: 1, reacted: false },
  ]);
  // Had the person held both, the plain heart stays theirs.
  const both = message(2, {
    revision: 2,
    reactions: [
      { emoji: plain, count: 1, reacted: true },
      { emoji: picture, count: 1, reacted: true },
    ],
  });
  assert.deepEqual(newerMessage(both, withOwnChange(heard, change, "ich", both)).reactions, [
    { emoji: plain, count: 1, reacted: true },
  ]);
  // An event about someone else that merges the two (a server of this release) still keeps the person's mark.
  const merged = message(2, { revision: 3, reactions: [{ emoji: plain, count: 2 }] });
  const other = { emoji: plain, memberId: "ben", added: true };
  assert.deepEqual(newerMessage(before, withOwnChange(merged, other, "ich", before)).reactions, [
    { emoji: plain, count: 2, reacted: true },
  ]);
});

// A reply as the server sends it outside the history: with its number in the thread.
function replyToo(overrides = {}) {
  return message(2, {
    id: "reply",
    clientId: "client-reply",
    threadRootId: "id-1",
    conversationPlace: { seq: 5, threadSeq: 2, root: replied() },
    ...overrides,
  });
}

function replied(overrides = {}) {
  return {
    id: "id-1",
    kind: "text",
    body: "Nachricht 1",
    mentions: [],
    groupMentions: [],
    customEmoji: [],
    attachmentCount: 0,
    deletedAt: null,
    revision: 3,
    lastReplySeq: 2,
    ...overrides,
  };
}

test("a reply that was also sent to the conversation has a place in the history and one in its thread", () => {
  assert.equal(historyEntry(replyToo())?.seq, 5);
  assert.equal(threadEntry(replyToo())?.seq, 2);
  // Read from the history, it finds its place in the thread again.
  assert.equal(threadEntry(historyEntry(replyToo())).seq, 2);
  // Any other reply is only in its thread, any other message only in the history.
  assert.equal(historyEntry(message(2, { threadRootId: "id-1", conversationPlace: null })), null);
  assert.equal(historyEntry(message(2, { threadRootId: "id-1" })), null);
  assert.equal(historyEntry(message(4))?.seq, 4);
  assert.equal(threadEntry(message(2, { threadRootId: "id-1", conversationPlace: null })).seq, 2);
});

test("a reply in the history stays in its place, also when a pod of the previous release reports a change", () => {
  const loaded = history([message(4), historyEntry(replyToo())]);
  const edited = replyToo({ conversationPlace: null, body: "neu", revision: 2 });
  const placed = placeMessage(loaded, edited, 5);
  assert.equal(placed.reload, false);
  const row = findMessage(placed.history, "reply");
  assert.equal(row?.body, "neu");
  assert.equal(row?.seq, 5);
  assert.equal(row?.conversationPlace?.seq, 5);
});

test("what a reply answers follows its changes, whichever copy arrives last", () => {
  const loaded = history([historyEntry(replyToo())]);
  const root = message(1, { body: "geändert", revision: 4, attachments: [{ id: "f1" }], thread: { lastReplySeq: 3 } });
  const changed = withRepliedMessage(loaded, root);
  const named = findMessage(changed, "reply")?.conversationPlace?.root;
  assert.equal(named?.body, "geändert");
  assert.equal(named?.attachmentCount, 1);
  assert.equal(named?.lastReplySeq, 3);
  assert.equal("callStartedWith" in named, false);
  const shared = { ...root, kind: "call", call: { startedWith: "screen" } };
  assert.equal(
    findMessage(withRepliedMessage(loaded, shared), "reply")?.conversationPlace?.root.callStartedWith,
    "screen",
  );
  // An older copy that comes with a change of the reply does not take that back.
  const placed = placeMessage(changed, replyToo({ seq: 5, body: "neu", revision: 2 }), 5);
  assert.equal(findMessage(placed.history, "reply")?.body, "neu");
  assert.equal(findMessage(placed.history, "reply")?.conversationPlace?.root.body, "geändert");
  // An older revision of the message itself changes nothing, and neither does another message.
  assert.equal(
    findMessage(withRepliedMessage(changed, message(1, { revision: 2, attachments: [] })), "reply")?.conversationPlace
      ?.root.body,
    "geändert",
  );
  assert.equal(withRepliedMessage(changed, message(9)), changed);
  assert.equal(withRepliedMessage(undefined, root), undefined);
});

test("a reply in the history stands apart, in its thread it continues its author's replies", () => {
  const options = { unreadAfterSeq: null, ownMemberId: "m-ben" };
  const inHistory = historyRows([message(4), historyEntry(replyToo()), message(6)], [], options);
  assert.deepEqual(
    inHistory.map((row) => row.grouped),
    [false, false, false],
  );
  const before = message(1, { id: "first", threadRootId: "id-1", conversationPlace: null });
  const inThread = historyRows([before, replyToo()], [], { ...options, inThread: true });
  assert.deepEqual(
    inThread.map((row) => row.grouped),
    [false, true],
  );
});

test("where the original of a forwarded message stands stays known when an event leaves it open", () => {
  const copy = { body: "Original", originalDeleted: false, place: "channel" };
  const origin = { conversationId: "c2", messageId: "id-1", permalink: "https://app.example/s/space/c/c2/m/id-1" };
  const told = message(2, { forwarded: { ...copy, origin } });
  const event = message(2, { revision: 2, forwarded: copy });
  assert.deepEqual(newerMessage(told, event).forwarded.origin, origin);
  // The same for somebody who was told that they cannot read it.
  const refused = message(2, { forwarded: { ...copy, origin: null } });
  assert.equal(newerMessage(refused, event).forwarded.origin, null);
  // A response decides, whatever was known; without one, it stays open.
  assert.equal(newerMessage(told, { ...event, forwarded: { ...copy, origin: null } }).forwarded.origin, null);
  assert.equal(newerMessage(message(2, { forwarded: copy }), event).forwarded.origin, undefined);
  // Of a deleted original nothing is left to lead to.
  const gone = message(2, { revision: 3, forwarded: { ...copy, body: "", place: null, originalDeleted: true } });
  assert.equal(newerMessage(told, gone).forwarded.origin, null);
  assert.equal(newerMessage(told, message(2, { revision: 3 })).forwarded, undefined);
});

test("a reply that is in the conversation names what the message it answers forwards, if that has no comment", () => {
  const place = { seq: 5, threadSeq: 1, root: { id: "id-1", revision: 1, lastReplySeq: 1 } };
  const shown = history([1, message(5, { threadRootId: "id-1", conversationPlace: place })]);
  const forwarded = {
    kind: "text",
    body: "Original",
    mentions: [ADA],
    groupMentions: [],
    customEmoji: [],
    attachments: [{ id: "f1" }],
  };
  const rootOf = (root) => historyMessages(withRepliedMessage(shown, root)).at(-1).conversationPlace.root;
  const silent = rootOf(message(1, { revision: 2, body: "", attachments: [], groupMentions: [], forwarded }));
  assert.equal(silent.body, "Original");
  assert.deepEqual(silent.mentions, [ADA]);
  assert.equal(silent.attachmentCount, 1);
  const spoken = rootOf(message(1, { revision: 2, body: "Lies das", attachments: [], groupMentions: [], forwarded }));
  assert.equal(spoken.body, "Lies das");
  assert.equal(spoken.attachmentCount, 0);
});
