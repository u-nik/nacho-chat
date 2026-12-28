import assert from "node:assert/strict";
import test from "node:test";
import { RETENTION_SUGGESTIONS } from "../../src/constants/retention.ts";
import {
  afterExpiry,
  channelInput,
  channelPeriodAt,
  choiceBefore,
  daysOf,
  isOwnChangeAhead,
  isShorter,
  keptFor,
  parsePeriod,
  periodAt,
  showsExpired,
  spaceInput,
  withoutExpired,
} from "../../src/lib/retention.ts";

const NOW = Date.parse("2030-03-10T12:00:00Z");
const BEFORE = "2030-03-10T11:59:59Z";
const EXACTLY = "2030-03-10T12:00:00Z";
const LATER = "2030-03-17T12:00:00Z";
const FOREVER = { days: null, next: null };

test("a period of the Space that waited applies from its moment on, whatever was loaded before", () => {
  const waiting = { days: null, next: { days: 90, from: LATER } };
  assert.equal(periodAt(waiting, NOW), waiting);
  assert.deepEqual(periodAt(waiting, Date.parse(LATER) - 1), waiting);
  assert.deepEqual(periodAt(waiting, Date.parse(LATER)), { days: 90, next: null });
  assert.deepEqual(periodAt({ days: 90, next: { days: 30, from: BEFORE } }, NOW), { days: 30, next: null });
  assert.deepEqual(periodAt({ days: 90, next: null }, NOW), { days: 90, next: null });
  // A server of the previous release says nothing about retention.
  assert.deepEqual(periodAt(undefined, NOW), FOREVER);
});

test("a channel follows the Space unless it has a period of its own", () => {
  const space = { days: 90, next: { days: 30, from: LATER } };
  assert.deepEqual(channelPeriodAt(null, space, NOW), space);
  assert.deepEqual(channelPeriodAt(undefined, space, NOW), space);
  assert.deepEqual(channelPeriodAt({ own: true, days: 365, next: null }, space, NOW), { days: 365, next: null });
  assert.deepEqual(channelPeriodAt({ own: true, days: null, next: null }, space, NOW), FOREVER);
  assert.deepEqual(channelPeriodAt({ own: true, days: 365, next: { own: true, days: 7, from: LATER } }, space, NOW), {
    days: 365,
    next: { days: 7, from: LATER },
  });
  assert.deepEqual(channelPeriodAt({ own: true, days: 365, next: { own: true, days: 7, from: EXACTLY } }, space, NOW), {
    days: 7,
    next: null,
  });
});

test("a channel that returns to the Space gets the period the Space has by then", () => {
  const back = { own: true, days: null, next: { own: false, days: null, from: LATER } };
  assert.deepEqual(channelPeriodAt(back, { days: 90, next: null }, NOW), {
    days: null,
    next: { days: 90, from: LATER },
  });
  const shorter = { days: 90, next: { days: 30, from: "2030-03-12T12:00:00Z" } };
  assert.deepEqual(channelPeriodAt(back, shorter, NOW), { days: null, next: { days: 30, from: LATER } });
  assert.deepEqual(channelPeriodAt(back, shorter, Date.parse(LATER)), { days: 30, next: null });
});

test("direct messages have the period of the Space for them, channels the other one", () => {
  const space = { retention: { channels: { days: 90, next: null }, directMessages: { days: 30, next: null } } };
  assert.equal(keptFor(space, { kind: "public" }, NOW).days, 90);
  assert.equal(keptFor(space, { kind: "private", retention: { own: true, days: 7, next: null } }, NOW).days, 7);
  assert.equal(keptFor(space, { kind: "dm" }, NOW).days, 30);
  assert.equal(keptFor(space, { kind: "group_dm" }, NOW).days, 30);
  assert.deepEqual(keptFor({}, { kind: "dm" }, NOW), FOREVER);
});

test("shorter is what deletes sooner; forever is the longest", () => {
  assert.equal(isShorter(30, 90), true);
  assert.equal(isShorter(30, null), true);
  assert.equal(isShorter(90, 90), false);
  assert.equal(isShorter(90, 30), false);
  assert.equal(isShorter(null, 30), false);
  assert.equal(isShorter(null, null), false);
});

test("a form shows what is set last, also while it waits", () => {
  assert.equal(spaceInput(undefined), "forever");
  assert.equal(spaceInput(FOREVER), "forever");
  assert.equal(spaceInput({ days: 90, next: null }), "90");
  assert.equal(spaceInput({ days: null, next: { days: 30, from: LATER } }), "30");
  assert.equal(channelInput(null), "space");
  assert.equal(channelInput(undefined), "space");
  assert.equal(channelInput({ own: true, days: null, next: null }), "forever");
  assert.equal(channelInput({ own: true, days: 7, next: null }), "7");
  assert.equal(channelInput({ own: false, days: null, next: { own: true, days: 30, from: LATER } }), "30");
  assert.equal(channelInput({ own: true, days: null, next: { own: false, days: null, from: LATER } }), "space");
});

test("only a change of the channel's own that still waits is taken back there", () => {
  assert.equal(isOwnChangeAhead(null, NOW), false);
  assert.equal(isOwnChangeAhead({ own: true, days: 7, next: null }, NOW), false);
  const next = { own: false, days: null, from: LATER };
  assert.equal(isOwnChangeAhead({ own: true, days: 7, next }, NOW), true);
  assert.equal(isOwnChangeAhead({ own: true, days: 7, next: { ...next, from: EXACTLY } }, NOW), false);
});

test("taking a change of a channel back restores whose its period was, also where both are as long", () => {
  const next = { own: true, days: 7, from: LATER };
  assert.deepEqual(choiceBefore({ own: false, days: 90, next }), { own: false, days: null });
  assert.deepEqual(choiceBefore({ own: true, days: 90, next }), { own: true, days: 90 });
  assert.deepEqual(choiceBefore({ own: true, days: null, next }), { own: true, days: null });
});

test("a channel that returns to the Space takes what waits there; one that never left it does not", () => {
  const space = { days: 90, next: { days: 30, from: LATER } };
  const follow = { own: false, days: null };
  const own = { own: true, days: 60, next: null };
  assert.equal(daysOf({ own: true, days: 7 }, own, space, NOW), 7);
  assert.equal(daysOf(follow, own, space, NOW), 30);
  assert.equal(daysOf(follow, own, { days: 90, next: null }, NOW), 90);
  // Its own shorter period still waits: until then the channel follows the Space.
  assert.equal(daysOf(follow, { own: false, days: 90, next: { own: true, days: 7, from: LATER } }, space, NOW), 90);
  // It has begun meanwhile, although nothing says so.
  assert.equal(daysOf(follow, { own: false, days: 90, next: { own: true, days: 7, from: BEFORE } }, space, NOW), 30);
  assert.equal(daysOf(follow, null, space, NOW), 90);
});

test("a period is forever, that of the Space or 1 to 3,650 days", () => {
  assert.deepEqual(parsePeriod("forever"), { own: true, days: null });
  assert.deepEqual(parsePeriod("space"), { own: false, days: null });
  assert.deepEqual(parsePeriod("1"), { own: true, days: 1 });
  assert.deepEqual(parsePeriod(" 3650 "), { own: true, days: 3650 });
  for (const input of ["", "0", "3651", "-1", "1.5", "90 days"]) {
    assert.equal(parsePeriod(input), null, input);
  }
  for (const days of RETENTION_SUGGESTIONS) {
    assert.deepEqual(parsePeriod(String(days)), { own: true, days });
  }
});

const ADA = { id: "m-ada", name: "Ada", status: "active" };
const UNTIL = "2030-03-01T12:00:00Z";
const OLD = "2030-03-01T11:00:00Z";
const YOUNG = "2030-03-01T12:00:01Z";

function message(seq, overrides = {}) {
  return {
    id: `id-${seq}`,
    conversationId: "c1",
    seq,
    clientId: `client-${seq}`,
    author: ADA,
    kind: "text",
    body: `Message ${seq}`,
    mentions: [ADA],
    mentionsAll: true,
    reactions: [{ emoji: "👍", count: 1, reacted: false }],
    attachments: [{ id: "f1" }],
    previews: [{ url: "https://example.org" }],
    pinned: { at: OLD, by: ADA },
    threadRootId: null,
    thread: null,
    call: null,
    revision: 1,
    editedAt: null,
    deletedAt: null,
    createdAt: OLD,
    permalink: `https://app.example/m/id-${seq}`,
    ...overrides,
  };
}

function thread(lastReplyAt) {
  return { replyCount: 2, lastReplyAt, participants: [ADA] };
}

test("what was said up to the moment is gone, exactly at it too; an edit does not make it younger", () => {
  assert.equal(afterExpiry(message(1), UNTIL), null);
  assert.equal(afterExpiry(message(1, { createdAt: UNTIL }), UNTIL), null);
  assert.equal(afterExpiry(message(1, { editedAt: YOUNG }), UNTIL), null);
  const young = message(2, { createdAt: YOUNG });
  assert.equal(afterExpiry(young, UNTIL), young);
});

test("a message with a younger reply leaves a placeholder without any of its content", () => {
  const left = afterExpiry(message(1, { thread: thread(YOUNG) }), UNTIL);
  assert.equal(left.deletedAt, UNTIL);
  assert.equal(left.body, "");
  assert.deepEqual([left.mentions, left.reactions, left.attachments, left.previews], [[], [], [], []]);
  assert.equal(left.mentionsAll, false);
  assert.equal(left.pinned, null);
  assert.equal(left.thread.replyCount, 2);
  // A placeholder there already stays what it is; without a younger reply it goes as well.
  const placeholder = message(1, { body: "", deletedAt: OLD, thread: thread(YOUNG) });
  assert.equal(afterExpiry(placeholder, UNTIL), placeholder);
  assert.equal(afterExpiry({ ...placeholder, thread: thread(OLD) }, UNTIL), null);
  assert.equal(afterExpiry(message(1, { threadRootId: "id-0" }), UNTIL), null);
});

test("the entry of a call goes with its time, but not before the call has ended", () => {
  const running = message(1, { kind: "call", call: { id: "call", endedAt: null } });
  assert.equal(afterExpiry(running, UNTIL), running);
  assert.equal(afterExpiry(message(1, { kind: "call", call: { id: "call", endedAt: OLD } }), UNTIL), null);
});

function history(...pages) {
  return { pages: pages.map((items) => ({ items })), pageParams: pages.map((_page, index) => ({ after: index })) };
}

test("a history loses what expired and the pages left empty, and stays the same object if nothing did", () => {
  const young = message(5, { createdAt: YOUNG });
  const before = history([message(1), message(2)], [message(3), young], [message(6, { createdAt: YOUNG })]);
  const after = withoutExpired(before, UNTIL);
  assert.deepEqual(
    after.history.pages.map((page) => page.items.map((entry) => entry.seq)),
    [[5], [6]],
  );
  assert.deepEqual(after.history.pageParams, [{ after: 1 }, { after: 2 }]);
  assert.equal(after.history.pages[0].items[0], young);
  assert.equal(after.open, false);
  assert.equal(withoutExpired(after.history, UNTIL).history, after.history);
});

test("a history with nothing left keeps one empty page, the last", () => {
  const { history: after } = withoutExpired(history([message(1)], [message(2)]), UNTIL);
  assert.deepEqual(after, { pages: [{ items: [] }], pageParams: [{ after: 1 }] });
});

test("what only the server can say stays open: a thread that goes on, the message a reply in the history answers", () => {
  assert.equal(withoutExpired(history([message(1, { thread: thread(YOUNG) })]), UNTIL).open, true);
  const reply = message(9, {
    createdAt: YOUNG,
    conversationPlace: { root: { id: "id-1", deletedAt: null, author: ADA, summary: "Message 1" } },
  });
  assert.equal(withoutExpired(history([reply]), UNTIL).open, true);
  assert.equal(withoutExpired(history([message(9, { createdAt: YOUNG })]), UNTIL).open, false);
});

test("a list is found to show an expired message wherever it holds it, but not one of another conversation", () => {
  const pins = { items: [{ pinnedAt: YOUNG, message: message(1) }] };
  assert.equal(showsExpired(pins, "c1", UNTIL), true);
  assert.equal(showsExpired(pins, "c2", UNTIL), false);
  assert.equal(showsExpired({ pages: [{ items: [{ root: message(3) }] }] }, "c1", UNTIL), true);
  // The direct messages, each with what was said last (directs.ts).
  const directs = { items: [{ conversationId: "c1", lastMessage: message(1) }], nextCursor: null };
  assert.equal(showsExpired(directs, "c1", UNTIL), true);
  assert.equal(showsExpired({ items: [{ conversationId: "c1", lastMessage: null }] }, "c1", UNTIL), false);
  assert.equal(showsExpired({ items: [message(4, { createdAt: YOUNG })] }, "c1", UNTIL), false);
  assert.equal(showsExpired(undefined, "c1", UNTIL), false);
  assert.equal(showsExpired(null, "c1", UNTIL), false);
});
