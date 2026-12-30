import assert from "node:assert/strict";
import test from "node:test";
import {
  canAskToAcknowledge,
  conversationName,
  conversationSections,
  countMessage,
  creationLine,
  directPeer,
  expired,
  favoriteOf,
  hasUnread,
  inactiveParticipants,
  isChannel,
  isMuted,
  isOwnChat,
  levelled,
  listCounts,
  mentionTotal,
  mergeConversation,
  mutedTotal,
  neighbourConversation,
  nothingUnread,
  pinned,
  reportedCount,
  reportedUnread,
  sidebarCounters,
  spaceCounts,
  spaceMentions,
  spaceMuted,
  spaceThreads,
  spaceUnread,
  starred,
  startConversation,
  unreadBadge,
  unreadTotal,
  waitingAcross,
  waitingIn,
  withAllRead,
  withBot,
  withConversation,
  withExpiry,
  withFavorite,
  withMessageSeq,
  withNotificationLevel,
  withoutConversation,
  withPinCount,
  withReadState,
  withReadTakenBack,
  withSpaceThreads,
  withSpaceUnread,
} from "../../src/lib/conversations.ts";
import { messages as de } from "../../src/messages/generated/de.ts";
import { messages as en } from "../../src/messages/generated/en.ts";

const ADA = { id: "m-ada", name: "Ada", status: "active" };
const BEN = { id: "m-ben", name: "Ben", status: "active" };
const CY = { id: "m-cy", name: "Cy", status: "deactivated" };
const GONE = { id: "m-weg", name: "", status: "removed" };

function channel(id, name, overrides = {}) {
  return {
    id,
    kind: "public",
    name,
    isMain: false,
    participants: [],
    lastSeq: 0,
    membership: { lastReadSeq: 0, unreadCount: 0 },
    ...overrides,
  };
}

function direct(id, participants, overrides = {}) {
  return channel(id, "", { kind: participants.length > 2 ? "group_dm" : "dm", participants, ...overrides });
}

function list(...items) {
  return { items, nextCursor: null };
}

function nameOf(conversation) {
  return conversationName(conversation, ADA.id, "de", "Gelöschter Nutzer", de.conversation.own.name);
}

test("channels are the public and private conversations", () => {
  assert.deepEqual(
    ["public", "private", "dm", "group_dm"].map((kind) => isChannel({ kind })),
    [true, true, false, false],
  );
});

test("a channel is named by its name; a direct message after the others", () => {
  assert.equal(nameOf(channel("c1", "allgemein")), "allgemein");
  assert.equal(nameOf(direct("d1", [ADA, BEN])), "Ben");
  assert.equal(nameOf(direct("d2", [ADA, BEN, CY])), "Ben und Cy");
  assert.equal(nameOf(direct("d3", [BEN, ADA, CY, GONE])), "Ben, Cy und Gelöschter Nutzer");
  assert.equal(
    conversationName(direct("d3", [ADA, BEN, CY, GONE]), ADA.id, "en", "Deleted user", en.conversation.own.name),
    "Ben, Cy, and Deleted user",
  );
});

test("the chat with oneself carries one's own name, marked as such, and is no other direct message", () => {
  const own = direct("d1", [ADA]);
  assert.equal(nameOf(own), "Ada (du)");
  assert.equal(conversationName(own, ADA.id, "en", "Deleted user", en.conversation.own.name), "Ada (you)");
  assert.equal(isOwnChat(own), true);
  assert.equal(isOwnChat(direct("d2", [ADA, BEN])), false);
  assert.equal(isOwnChat(direct("d3", [ADA, BEN, CY])), false);
  assert.equal(isOwnChat(channel("c1", "allgemein")), false);
});

test("whoever of the others is no longer active is named", () => {
  assert.deepEqual(inactiveParticipants(direct("d1", [ADA, BEN, CY, GONE]), ADA.id), [CY, GONE]);
  assert.deepEqual(inactiveParticipants(direct("d1", [ADA, BEN]), ADA.id), []);
});

test("a two-person direct message shows the status of the active counterpart, otherwise of nobody", () => {
  assert.equal(directPeer(direct("d1", [ADA, BEN]), ADA.id), BEN);
  // In a conversation with oneself, it is oneself.
  assert.equal(directPeer(direct("d2", [ADA]), ADA.id), ADA);
  assert.equal(directPeer(direct("d3", [ADA, CY]), ADA.id), undefined, "whoever is deactivated has no status");
  assert.equal(directPeer(direct("d4", [ADA, BEN, CY]), ADA.id), undefined, "a group does not have a single status");
  assert.equal(directPeer(channel("c1", "allgemein"), ADA.id), undefined);
});

test("a direct message with a bot carries the mark, also once the bot is removed", () => {
  const bot = { ...BEN, id: "m-bot", name: "Deploy", kind: "bot" };
  assert.equal(withBot(direct("d1", [ADA, bot]), ADA.id), true);
  assert.equal(
    withBot(direct("d2", [ADA, { ...bot, status: "removed" }]), ADA.id),
    true,
    "without presence, still a bot",
  );
  assert.equal(withBot(direct("d3", [ADA, BEN]), ADA.id), false);
  assert.equal(withBot(direct("d4", [ADA, bot, BEN]), ADA.id), false, "a group is no conversation with a bot");
  assert.equal(withBot(channel("c1", "allgemein"), ADA.id), false);
});

test("a keyboard shortcut switches to the next or previous conversation and wraps around at the end", () => {
  const unread = { membership: { lastReadSeq: 0, unreadCount: 2 } };
  const ordered = [channel("c1", "a"), channel("c2", "b", unread), channel("c3", "c"), channel("c4", "d", unread)];
  const to = (currentId, step, unreadOnly = false) =>
    neighbourConversation(ordered, currentId, step, unreadOnly)?.id ?? null;
  assert.equal(to("c1", 1), "c2");
  assert.equal(to("c4", 1), "c1", "after the last comes the first");
  assert.equal(to("c1", -1), "c4");
  assert.equal(to(null, 1), "c1", "without a shown conversation it starts at the front");
  assert.equal(to(null, -1), "c4");
  assert.equal(to("c2", 1, true), "c4", "read ones are skipped");
  assert.equal(to("c4", 1, true), "c2");
  assert.equal(to("c1", -1, true), "c4");
  // A muted conversation is only a target if the person is mentioned there: it does not report its unread messages.
  const muted = (id, mentionCount) =>
    channel(id, id, { membership: { lastReadSeq: 0, unreadCount: 4, mentionCount, notificationLevel: "muted" } });
  const quiet = [ordered[0], muted("c5", 0), muted("c6", 1), ordered[1]];
  assert.equal(neighbourConversation(quiet, "c1", 1, true)?.id, "c6", "the muted one without a mention is skipped");
  assert.equal(neighbourConversation(quiet, "c2", -1, true)?.id, "c6");
  assert.equal(neighbourConversation(quiet, "c1", 1, false)?.id, "c5", "without the restriction every one counts");
  // The shown one is the only one with unread messages or the only one at all: no target.
  assert.equal(neighbourConversation([ordered[0], ordered[1]], "c2", 1, true), null);
  assert.equal(neighbourConversation([ordered[0]], "c1", 1, false), null);
  assert.equal(neighbourConversation([], null, 1, false), null);
});

test("the sidebar separates channels and direct messages and sorts them by name", () => {
  const sections = conversationSections(
    [
      channel("c3", "Zentrale"),
      channel("c2", "kanal-10"),
      direct("d1", [ADA, CY]),
      channel("c1", "kanal-2"),
      channel("c4", "ärger", { kind: "private" }),
      direct("d2", [ADA, BEN]),
    ],
    nameOf,
    "de",
  );
  // Digits count as numbers, case does not count, umlauts sort with their base letter.
  assert.deepEqual(
    sections.channels.map((entry) => entry.name),
    ["ärger", "kanal-2", "kanal-10", "Zentrale"],
  );
  assert.deepEqual(
    sections.directs.map((entry) => entry.id),
    ["d2", "d1"],
  );
});

test("the favorites stand together by name, channels and direct messages alike, and nowhere else", () => {
  const favorite = (entry, value) => ({ ...entry, membership: { ...entry.membership, favorite: value } });
  const sections = conversationSections(
    [
      favorite(channel("c1", "zentrale"), true),
      favorite(channel("c2", "allgemein"), false),
      favorite(direct("d1", [ADA, BEN]), true),
      favorite(direct("d2", [ADA, CY]), false),
      // A pod of the previous release says nothing about stars.
      channel("c3", "technik"),
    ],
    nameOf,
    "de",
  );
  const ids = (list) => list.map((entry) => entry.id);
  assert.deepEqual(ids(sections.favorites), ["d1", "c1"]);
  assert.deepEqual(ids(sections.channels), ["c2", "c3"]);
  assert.deepEqual(ids(sections.directs), ["d2"]);
});

test("the star is the member's own: without a membership, or from an older server, there is none to set", () => {
  const plain = channel("c1", "a", { membership: { lastReadSeq: 0, unreadCount: 0, favorite: false } });
  assert.equal(favoriteOf(plain), false);
  assert.equal(favoriteOf(channel("c2", "b", { membership: null })), null);
  assert.equal(favoriteOf(channel("c3", "c")), null);
  const before = { items: [plain, channel("c2", "b")] };
  const after = withFavorite(before, "c1", true);
  assert.equal(favoriteOf(after.items[0]), true);
  assert.equal(after.items[1], before.items[1]);
  assert.equal(favoriteOf(withFavorite(after, "c1", false).items[0]), false);
  assert.equal(withFavorite(before, "fremd", true), before);
  assert.equal(withFavorite(undefined, "c1", true), undefined);
  assert.equal(starred(plain, false), plain);
  const watched = channel("c3", "c", { membership: null });
  assert.equal(starred(watched, true), watched);
});

test("equal names keep a stable order", () => {
  const items = [direct("d2", [ADA, BEN]), direct("d1", [ADA, { ...BEN, id: "m-ben-2" }])];
  assert.deepEqual(
    conversationSections(items, nameOf, "de").directs.map((entry) => entry.id),
    ["d1", "d2"],
  );
});

test("a Space opens in the most recently opened conversation, otherwise in the main channel", () => {
  const items = [channel("c1", "allgemein", { isMain: true }), channel("c2", "technik")];
  assert.equal(startConversation(items, "c2")?.id, "c2");
  assert.equal(startConversation(items, null)?.id, "c1");
  // The remembered one is no longer in the own list.
  assert.equal(startConversation(items, "weg")?.id, "c1");
  assert.equal(startConversation([channel("c2", "technik")], null), null);
  assert.equal(startConversation([], "c2"), null);
});

test("a guest has no main channel: their Space opens in their first open channel by name", () => {
  const items = [
    direct("d1", [ADA, BEN]),
    channel("c3", "zeta", { archivedAt: null }),
    channel("c4", "alt", { archivedAt: "2026-01-01T00:00:00Z" }),
    channel("c2", "projekt", { archivedAt: null }),
  ];
  assert.equal(startConversation(items, null, true)?.id, "c2");
  // The remembered one still comes first.
  assert.equal(startConversation(items, "c3", true)?.id, "c3");
  assert.equal(startConversation([direct("d1", [ADA, BEN])], null, true), null);
  // Without the hint, a list without a main channel leads nowhere, as before.
  assert.equal(startConversation(items, null), null);
});

test("the counter of a Space is the sum of its conversations and caps at 99+", () => {
  const items = [
    channel("c1", "a", { membership: { lastReadSeq: 0, unreadCount: 3 } }),
    channel("c2", "b", { membership: { lastReadSeq: 0, unreadCount: 4 } }),
    channel("c3", "c", { membership: null }),
  ];
  assert.equal(unreadTotal(items), 7);
  assert.equal(unreadTotal([]), 0);
  assert.equal(unreadBadge(1), "1");
  assert.equal(unreadBadge(99), "99");
  assert.equal(unreadBadge(100), "99+");
});

test("the counters of the sidebar show the unread messages first, then the mentions, and none at 0", () => {
  assert.deepEqual(sidebarCounters({ unread: 5, mentions: 2 }), ["unread", "mentions"]);
  assert.deepEqual(sidebarCounters({ unread: 0, mentions: 2 }), ["mentions"]);
  assert.deepEqual(sidebarCounters({ unread: 5, mentions: 0 }), ["unread"]);
  assert.deepEqual(sidebarCounters({ unread: 0, mentions: 0 }), []);
});

function state(data, id = "c1") {
  const entry = data.items.find((conversation) => conversation.id === id);
  return [entry.lastSeq, entry.membership.lastReadSeq, entry.membership.unreadCount];
}

test("another person's message counts as unread, the own one sets the read state", () => {
  const before = list(channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 2, unreadCount: 2 } }));
  assert.deepEqual(state(withMessageSeq(before, "c1", 5, false)), [5, 2, 3]);
  assert.deepEqual(state(withMessageSeq(before, "c1", 5, true)), [5, 5, 0]);
  assert.deepEqual(state(before), [4, 2, 2], "the old state stays untouched");
});

test("the same message from response and event counts once, an older one not at all", () => {
  const before = list(channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 4, unreadCount: 0 } }));
  const once = withMessageSeq(before, "c1", 5, false);
  assert.deepEqual(state(withMessageSeq(once, "c1", 5, false)), [5, 4, 1]);
  assert.deepEqual(state(withMessageSeq(once, "c1", 3, false)), [5, 4, 1]);
  // The own message whose event arrives late does not set the read state back.
  assert.deepEqual(state(withMessageSeq(withReadState(once, "c1", 5), "c1", 4, true)), [5, 5, 0]);
});

function unreadOf(spaceId, unreadCount, mentionCount, threadCount) {
  return { spaceId, unreadCount, mentionCount, threadCount, mutedCount: 0 };
}

function unreadIn(id, overrides = {}) {
  return channel(id, id, {
    lastSeq: 9,
    membership: { lastReadSeq: 4, unreadCount: 5, mentionCount: 2, notificationLevel: "all", ...overrides },
  });
}

const counted = (data, id) => {
  const { lastReadSeq, unreadCount, mentionCount } = data.items.find((entry) => entry.id === id).membership;
  return [lastReadSeq, unreadCount, mentionCount];
};

test("marking as read empties the chosen conversations or all, muted ones with their mentions too", () => {
  const read = unreadIn("c3", { lastReadSeq: 9, unreadCount: 0, mentionCount: 0 });
  const before = list(unreadIn("c1"), unreadIn("c2", { notificationLevel: "muted" }), read);
  assert.equal(hasUnread(before.items), true);
  assert.equal(hasUnread([before.items[1]]), true, "a muted one can be marked as read");
  assert.equal(hasUnread([read]), false);
  assert.equal(hasUnread([channel("c4", "not joined", { membership: null })]), false);

  const one = withAllRead(before, ["c2", "c3", "elsewhere"]);
  assert.deepEqual(counted(one, "c1"), [4, 5, 2]);
  assert.deepEqual(counted(one, "c2"), [9, 0, 0]);
  assert.equal(one.items[2], read, "what is read stays as it is");
  assert.equal(hasUnread(withAllRead(before, null).items), false);
});

test("a refused marking comes back, except where something else has changed the read state since", () => {
  const before = list(unreadIn("c1"), unreadIn("c2"), unreadIn("c3"), unreadIn("c4"));
  const read = withAllRead(before, ["c1", "c2", "c3"]);
  // Meanwhile a message with a mention arrives in c1, c2 is marked as unread from 7 on, c3 is left, and c4 is read.
  let now = withMessageSeq(read, "c1", 10, false, true);
  now = withReadState(now, "c2", 6, 1);
  now = withReadState(withoutConversation(now, "c3"), "c4", 9);
  const back = withReadTakenBack(now, before, read);
  assert.deepEqual(counted(back, "c1"), [4, 6, 3]);
  assert.deepEqual(counted(back, "c2"), [6, 3, 1]);
  assert.deepEqual(
    back.items.map((entry) => entry.id),
    ["c1", "c2", "c4"],
  );
  assert.deepEqual(counted(back, "c4"), [9, 0, 0]);
});

test("a refused marking does not bring back what retention has removed since", () => {
  const before = list(unreadIn("c1"), unreadIn("c2"));
  const read = withAllRead(before, null);
  // Meanwhile the messages of c1 up to 7 go, and all of c2.
  const now = { ...read, items: [expired(read.items[0], 7), expired(read.items[1], 9)] };
  const back = withReadTakenBack(now, before, read);
  assert.deepEqual(counted(back, "c1"), [7, 2, 2]);
  assert.deepEqual(counted(back, "c2"), [9, 0, 0]);
});

test("the threads of a Space are set without its other counters", () => {
  const counts = { spaces: [unreadOf("s1", 2, 1, 3), unreadOf("s2", 1, 0, 4)] };
  assert.deepEqual(withSpaceThreads(counts, "s1", 0), { spaces: [unreadOf("s1", 2, 1, 0), counts.spaces[1]] });
  assert.equal(withSpaceThreads(counts, "s1", 3), counts);
  assert.equal(withSpaceThreads(counts, "unknown", 0), counts);
  assert.equal(withSpaceThreads(undefined, "s1", 0), undefined);
});

test("a new message counts in the list someone shows; otherwise the Space counter counts itself", () => {
  const shown = list(channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 4, unreadCount: 0 } }));
  const counted = countMessage(shown, "c1", 5, false);
  assert.equal(counted.kind, "listed");
  assert.deepEqual(state(counted.list), [5, 4, 1]);
  assert.deepEqual(state(countMessage(shown, "c1", 5, true).list), [5, 5, 0]);
  // The same message a second time changes nothing.
  assert.deepEqual(state(countMessage(counted.list, "c1", 5, false).list), [5, 4, 1]);
  // No list that counts (the Space is not open): another person's message counts one, the own one nothing.
  assert.deepEqual(countMessage(undefined, "c1", 5, false), { kind: "unlisted", unread: 1, mentions: 0 });
  assert.deepEqual(countMessage(undefined, "c1", 5, true), { kind: "unlisted", unread: 0, mentions: 0 });
  // If it mentions the person, that counts too; the own message mentions nobody for oneself.
  assert.deepEqual(countMessage(undefined, "c1", 5, false, true), { kind: "unlisted", unread: 1, mentions: 1 });
  assert.deepEqual(countMessage(undefined, "c1", 5, true, true), { kind: "unlisted", unread: 0, mentions: 0 });
});

function mentions(data, id = "c1") {
  return data.items.find((conversation) => conversation.id === id).membership.mentionCount;
}

test("a mention counts once if the message is new, and never for the own one", () => {
  const before = list(
    channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 4, unreadCount: 0, mentionCount: 0 } }),
  );
  const once = withMessageSeq(before, "c1", 5, false, true);
  assert.equal(mentions(once), 1);
  assert.equal(mentions(withMessageSeq(once, "c1", 5, false, true)), 1, "response and event of the same message");
  assert.equal(mentions(withMessageSeq(once, "c1", 6, false, false)), 1);
  assert.equal(mentions(withMessageSeq(once, "c1", 6, false, true)), 2);
  assert.equal(mentions(withMessageSeq(before, "c1", 5, true, true)), 0);
  assert.equal(mentions(countMessage(before, "c1", 5, false, true).list), 1);
  assert.equal(mentionTotal(once.items), 1);
  assert.equal(mentionTotal([channel("c9", "x", { membership: null })]), 0);
});

test("whoever read everything is mentioned nowhere; otherwise the server's count with the read state applies", () => {
  const before = list(
    channel("c1", "a", { lastSeq: 9, membership: { lastReadSeq: 4, unreadCount: 5, mentionCount: 3 } }),
  );
  assert.equal(mentions(withReadState(before, "c1", 9)), 0);
  assert.equal(mentions(withReadState(before, "c1", 9, 2)), 0, "without unread messages no mention is open");
  assert.equal(mentions(withReadState(before, "c1", 6, 1)), 1);
  assert.equal(mentions(withReadState(before, "c1", 6)), 3, "a server before M3 does not name the number");
  // Whoever sends has read up to there.
  assert.equal(mentions(withMessageSeq(before, "c1", 10, true)), 0);
});

test("what an application wrote for the person marks nothing before it as read", () => {
  const nothingUnread = list(channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 4, unreadCount: 0 } }));
  assert.deepEqual(state(withMessageSeq(nothingUnread, "c1", 5, true, false, true)), [5, 5, 0]);
  const unread = list(
    channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 2, unreadCount: 2, mentionCount: 1 } }),
  );
  const counted = withMessageSeq(unread, "c1", 5, true, true, true);
  assert.deepEqual(state(counted), [5, 2, 3]);
  assert.equal(mentions(counted), 1, "it mentions nobody for the person themselves");
  assert.deepEqual(state(countMessage(unread, "c1", 5, true, false, 0, true).list), [5, 2, 3]);
  // Without a list, only the server knows whether something was unread.
  assert.deepEqual(countMessage(undefined, "c1", 5, true, false, 0, true), { kind: "uncertain" });
  assert.deepEqual(countMessage(undefined, "c1", 5, false, false, 0, true), {
    kind: "unlisted",
    unread: 1,
    mentions: 0,
  });
});

test("if the shown list lacks a message's conversation, the list is stale", () => {
  // Only members hear messages: the conversation belongs in the list, so it reloads instead of swallowing the
  // message.
  const shown = list(channel("c1", "a"));
  assert.deepEqual(countMessage(shown, "neu", 1, false), { kind: "missing" });
  assert.deepEqual(countMessage(shown, "neu", 1, true), { kind: "missing" });
  assert.deepEqual(countMessage(list(), "neu", 1, false), { kind: "missing" });
});

test("a conversation that is not in the list does not change it", () => {
  const before = list(channel("c1", "a"));
  assert.equal(withMessageSeq(before, "fremd", 1, false), before);
  assert.equal(withReadState(before, "fremd", 1), before);
  assert.equal(withoutConversation(before, "fremd"), before);
  assert.equal(withMessageSeq(undefined, "c1", 1, false), undefined);
  assert.equal(withReadState(undefined, "c1", 1), undefined);
});

test("the read state moves forward and back, the counter follows from both sequence numbers", () => {
  const before = list(channel("c1", "a", { lastSeq: 9, membership: { lastReadSeq: 4, unreadCount: 5 } }));
  assert.deepEqual(state(withReadState(before, "c1", 9)), [9, 9, 0]);
  assert.deepEqual(state(withReadState(before, "c1", 2)), [9, 2, 7]);
  // A state beyond the end the list knows never yields a negative counter.
  assert.deepEqual(state(withReadState(before, "c1", 12)), [9, 12, 0]);
});

test("the freshly loaded state keeps what the list already knows from events", () => {
  const known = channel("c1", "alt", { lastSeq: 8, membership: { lastReadSeq: 8, unreadCount: 0 } });
  // Loaded before the own message 8 was stored.
  const loaded = channel("c1", "neu", { lastSeq: 7, membership: { lastReadSeq: 5, unreadCount: 2 } });
  const merged = mergeConversation(known, loaded);
  assert.equal(merged.name, "neu");
  assert.deepEqual([merged.lastSeq, merged.membership.lastReadSeq, merged.membership.unreadCount], [8, 8, 0]);

  // The server is ahead of the list: its state applies.
  const fresh = channel("c1", "neu", { lastSeq: 12, membership: { lastReadSeq: 10, unreadCount: 2 } });
  const adopted = mergeConversation(known, fresh);
  assert.deepEqual([adopted.lastSeq, adopted.membership.lastReadSeq, adopted.membership.unreadCount], [12, 10, 2]);
  assert.equal(mergeConversation(undefined, fresh), fresh);
});

test("a conversation is added to the list, replaces its entry or disappears", () => {
  const before = list(channel("c1", "a"));
  assert.deepEqual(
    withConversation(before, channel("c2", "b")).items.map((entry) => entry.id),
    ["c1", "c2"],
  );
  assert.equal(withConversation(before, channel("c1", "umbenannt")).items[0].name, "umbenannt");
  // Whoever no longer belongs to it no longer has it in the own list.
  assert.deepEqual(withConversation(before, channel("c1", "a", { membership: null })).items, []);
  assert.deepEqual(withoutConversation(before, "c1").items, []);
  assert.equal(withConversation(undefined, channel("c1", "a")), undefined);
});

test("the counter of a Space can be read and set; an unknown Space is added", () => {
  const counts = { spaces: [{ spaceId: "s1", unreadCount: 3, mentionCount: 1, threadCount: 2 }] };
  assert.equal(spaceUnread(counts, "s1"), 3);
  assert.equal(spaceUnread(counts, "s2"), 0);
  assert.equal(spaceUnread(undefined, "s1"), 0);
  assert.deepEqual(withSpaceUnread(counts, "s1", 0).spaces, [
    { spaceId: "s1", unreadCount: 0, mentionCount: 1, threadCount: 2, mutedCount: 0 },
  ]);
  assert.deepEqual(withSpaceUnread(counts, "s2", 5).spaces, [
    { spaceId: "s1", unreadCount: 3, mentionCount: 1, threadCount: 2 },
    { spaceId: "s2", unreadCount: 5, mentionCount: 0, threadCount: 0, mutedCount: 0 },
  ]);
  assert.equal(withSpaceUnread(counts, "s1", 3), counts, "without a change it stays the same object");
  assert.equal(withSpaceUnread(undefined, "s1", 3), undefined);
});

test("besides unread messages a Space counts mentions and unread threads", () => {
  const counts = { spaces: [{ spaceId: "s1", unreadCount: 3, mentionCount: 1, threadCount: 2 }] };
  assert.equal(spaceMentions(counts, "s1"), 1);
  assert.equal(spaceMentions(counts, "s2"), 0);
  assert.equal(spaceThreads(counts, "s1"), 2);
  assert.equal(spaceThreads(undefined, "s1"), 0);
  assert.deepEqual(withSpaceUnread(counts, "s1", 4, 2).spaces, [
    { spaceId: "s1", unreadCount: 4, mentionCount: 2, threadCount: 2, mutedCount: 0 },
  ]);
  assert.deepEqual(withSpaceUnread(counts, "s2", 1, 1).spaces[1], {
    spaceId: "s2",
    unreadCount: 1,
    mentionCount: 1,
    threadCount: 0,
    mutedCount: 0,
  });
  assert.equal(withSpaceUnread(counts, "s1", 3, 1), counts);
  assert.notEqual(withSpaceUnread(counts, "s1", 3, 0), counts);
});

test("in the Space rail the shown Space counts its list, the others the counter; a deleted one counts nothing", () => {
  const counts = {
    spaces: [
      { spaceId: "s1", unreadCount: 3, mentionCount: 1, threadCount: 2 },
      { spaceId: "s2", unreadCount: 4, mentionCount: 2, threadCount: 1 },
      { spaceId: "s3", unreadCount: 5, mentionCount: 5, threadCount: 5 },
    ],
  };
  const listed = listCounts(
    list(
      channel("c1", "a", { membership: { lastReadSeq: 0, unreadCount: 1, mentionCount: 1 } }),
      channel("c2", "b", { membership: { lastReadSeq: 0, unreadCount: 6, notificationLevel: "muted" } }),
    ),
  );
  assert.deepEqual(listed, { unread: 1, mentions: 1 });
  const s1 = { id: "s1", deletion: null };
  const s2 = { id: "s2" };
  const gone = { id: "s3", deletion: { deletedAt: "2026-12-01T00:00:00Z" } };
  assert.deepEqual(spaceCounts(s1, counts, listed), { unread: 1, mentions: 1, threads: 2 }, "threads from the counter");
  assert.deepEqual(spaceCounts(s1, counts, undefined), { unread: 3, mentions: 1, threads: 2 });
  assert.deepEqual(spaceCounts(gone, counts, undefined), { unread: 0, mentions: 0, threads: 0 });
  assert.deepEqual(spaceCounts(s2, undefined, undefined), { unread: 0, mentions: 0, threads: 0 });
  // The button that opens the drawer names the sum of all Spaces.
  assert.deepEqual(waitingAcross([s1, s2, gone], counts, "s1", listed), [
    { kind: "unread", count: 5 },
    { kind: "threads", count: 3 },
    { kind: "mentions", count: 3 },
  ]);
  assert.deepEqual(waitingAcross([s1, s2, gone], counts, null, listed), [
    { kind: "unread", count: 7 },
    { kind: "threads", count: 3 },
    { kind: "mentions", count: 3 },
  ]);
  // The activity of the Space shown counts the mentions in its threads as well; those of its channels are not added twice.
  assert.deepEqual(waitingAcross([s1, s2], counts, "s1", listed, 1).at(-1), { kind: "mentions", count: 3 });
  assert.deepEqual(waitingAcross([s1, s2], counts, "s1", listed, 4).at(-1), { kind: "mentions", count: 6 });
  assert.deepEqual(waitingAcross([gone], counts, null, undefined), []);
});

test("a muted conversation does not count toward the Space's unread messages, its mentions do", () => {
  const loud = channel("c1", "a", { membership: { lastReadSeq: 0, unreadCount: 3, mentionCount: 1 } });
  const muted = channel("c2", "b", {
    lastSeq: 5,
    membership: { lastReadSeq: 0, unreadCount: 5, mentionCount: 2, notificationLevel: "muted" },
  });
  const quiet = channel("c3", "c", {
    membership: { lastReadSeq: 0, unreadCount: 2, mentionCount: 0, notificationLevel: "mentions" },
  });
  assert.equal(isMuted(muted), true);
  assert.equal(isMuted(quiet), false);
  // A server before M4 names no level, and whoever is only viewing has none.
  assert.equal(isMuted(loud), false);
  assert.equal(isMuted(channel("c4", "d", { membership: null })), false);
  assert.equal(unreadTotal([loud, muted, quiet]), 5);
  // What a conversation reports applies equally in the sidebar, in the quick switcher and for the shortcuts.
  assert.deepEqual([loud, muted, quiet].map(reportedUnread), [3, 0, 2]);
  assert.deepEqual([loud, muted, quiet].map(reportedCount), [3, 2, 2], "a muted one reports only its mentions");
  assert.equal(reportedCount(channel("c4", "d", { membership: null })), 0);
  assert.equal(mentionTotal([loud, muted, quiet]), 3);
  assert.equal(mutedTotal([loud, muted, quiet]), 1);
  // Its own counter stays: whoever opens it sees how much is waiting there.
  assert.deepEqual(state(withMessageSeq(list(muted), "c2", 6, false), "c2"), [6, 0, 6]);
});

test("the chosen level is stored on the membership and leaves everything else as it is", () => {
  const before = list(
    channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 1, unreadCount: 3, notificationLevel: "mentions" } }),
    channel("c2", "b"),
  );
  const after = withNotificationLevel(before, "c1", "muted");
  assert.deepEqual(after.items[0].membership, { lastReadSeq: 1, unreadCount: 3, notificationLevel: "muted" });
  assert.equal(after.items[1], before.items[1]);
  assert.equal(unreadTotal(after.items), 0);
  assert.equal(unreadTotal(withNotificationLevel(after, "c1", "all").items), 3);
  assert.equal(withNotificationLevel(before, "fremd", "muted"), before);
  assert.equal(withNotificationLevel(undefined, "c1", "muted"), undefined);
  // The same level again and a conversation the person does not belong to stay the same object.
  assert.equal(levelled(before.items[0], "mentions"), before.items[0]);
  const watched = channel("c3", "c", { membership: null });
  assert.equal(levelled(watched, "muted"), watched);
});

test("without a list, the browser does not know in a Space with muted conversations whether a message counts", () => {
  assert.deepEqual(countMessage(undefined, "c1", 5, false, false, 0), { kind: "unlisted", unread: 1, mentions: 0 });
  assert.deepEqual(countMessage(undefined, "c1", 5, false, true, 0), { kind: "unlisted", unread: 1, mentions: 1 });
  assert.deepEqual(countMessage(undefined, "c1", 5, false, false, 1), { kind: "uncertain" });
  assert.deepEqual(countMessage(undefined, "c1", 5, false, true, 2), { kind: "uncertain" });
  // The own message never counts; a muted conversation does not change that.
  assert.deepEqual(countMessage(undefined, "c1", 5, true, false, 1), { kind: "unlisted", unread: 0, mentions: 0 });
  // With the list the browser computes itself: it knows the level of every conversation.
  const shown = list(
    channel("c1", "a", { membership: { lastReadSeq: 0, unreadCount: 0, notificationLevel: "muted" } }),
  );
  const counted = countMessage(shown, "c1", 1, false, false, 1);
  assert.equal(counted.kind, "listed");
  assert.equal(unreadTotal(counted.list.items), 0);
});

test("a Space names how many conversations are muted; an older server does not", () => {
  const counts = {
    spaces: [
      { spaceId: "s1", unreadCount: 3, mentionCount: 1, threadCount: 2, mutedCount: 2 },
      { spaceId: "s2", unreadCount: 0, mentionCount: 0, threadCount: 0 },
    ],
  };
  assert.equal(spaceMuted(counts, "s1"), 2);
  assert.equal(spaceMuted(counts, "s2"), 0);
  assert.equal(spaceMuted(counts, "s3"), 0);
  assert.equal(spaceMuted(undefined, "s1"), 0);
  // Without a value the number stays; with one it follows the list.
  assert.equal(withSpaceUnread(counts, "s1", 4).spaces[0].mutedCount, 2);
  assert.equal(withSpaceUnread(counts, "s1", 3, 1, 3).spaces[0].mutedCount, 3);
  assert.equal(withSpaceUnread(counts, "s1", 3, 1, 2), counts);
});

test("the label of a Space names what its counter consists of: a thread is not an unread message", () => {
  assert.deepEqual(waitingIn(0, 0, 0), []);
  assert.deepEqual(waitingIn(0, 2, 0), [{ kind: "threads", count: 2 }]);
  assert.deepEqual(waitingIn(3, 0, 0), [{ kind: "unread", count: 3 }]);
  assert.deepEqual(waitingIn(3, 2, 1), [
    { kind: "unread", count: 3 },
    { kind: "threads", count: 2 },
    { kind: "mentions", count: 1 },
  ]);
});

test("only where nothing is unread in any Space may a tab clear the app's icon", () => {
  const space = (spaceId, unreadCount, mentionCount, threadCount) => ({
    spaceId,
    unreadCount,
    mentionCount,
    threadCount,
    mutedCount: 0,
  });
  // Not loaded yet: nothing is known.
  assert.equal(nothingUnread(undefined), false);
  assert.equal(nothingUnread({ spaces: [] }), true);
  assert.equal(nothingUnread({ spaces: [space("a", 0, 0, 0), space("b", 0, 0, 0)] }), true);
  assert.equal(nothingUnread({ spaces: [space("a", 0, 0, 0), space("b", 2, 0, 0)] }), false);
  // A mention in a muted conversation is not in the unread count, only in the mentions: the tab cannot tell it from one
  // the icon counts, so it leaves the icon alone.
  assert.equal(nothingUnread({ spaces: [space("a", 0, 1, 0)] }), false);
  // A mention in a reply sits in a followed thread.
  assert.equal(nothingUnread({ spaces: [space("a", 0, 0, 1)] }), false);
});

test("the number of pins an event names replaces the member's; the rest of the list stays as it is", () => {
  const counted = (pinCount) => ({ membership: { lastReadSeq: 0, unreadCount: 0, pinCount } });
  const before = { items: [channel("c1", "a", counted(2)), channel("c2", "b", counted(0))], nextCursor: null };
  const after = withPinCount(before, "c1", 3);
  assert.equal(after.items[0].membership.pinCount, 3);
  assert.equal(after.items[0].membership.unreadCount, 0);
  assert.equal(after.items[1], before.items[1]);
  assert.equal(withPinCount(after, "c1", 0).items[0].membership.pinCount, 0);
  // The same number again, another Space's conversation and no list stay as they are.
  assert.equal(withPinCount(before, "c1", 2), before);
  assert.equal(withPinCount(before, "fremd", 1), before);
  assert.equal(withPinCount(undefined, "c1", 1), undefined);
  // A list from a server of the previous release names no number; the event brings one.
  const old = { items: [channel("c1", "a")], nextCursor: null };
  assert.equal(withPinCount(old, "c1", 1).items[0].membership.pinCount, 1);
  assert.equal(pinned(before.items[0], 2), before.items[0]);
  // Whoever has not joined a channel sees no number.
  const watched = channel("c3", "c", { membership: null });
  assert.equal(pinned(watched, 4), watched);
});

test("somebody of another space in a direct message has no status here", () => {
  const eve = { ...BEN, id: "m-eve", name: "Eve", kind: "external", externalSpace: "Acme" };
  assert.equal(directPeer(direct("d1", [ADA, eve]), ADA.id), undefined);
});

test("a message can ask for acknowledgement where somebody could give it", () => {
  const person = (member, overrides) => ({ ...member, kind: "person", ...overrides });
  const ada = person(ADA);
  const asks = (...others) => canAskToAcknowledge(direct("d1", [ada, ...others]), ADA.id);
  assert.equal(asks(person(BEN)), true);
  assert.equal(asks(person(CY), person(BEN)), true);
  assert.equal(asks(), false);
  assert.equal(asks(person(CY)), false);
  assert.equal(asks({ ...BEN, kind: "bot" }), false);
  assert.equal(asks({ ...BEN, kind: "external" }), false);
  // More people can join a channel.
  assert.equal(canAskToAcknowledge(channel("c1", "a"), ADA.id), true);
});

// What the start of a channel takes from a catalog.
function creationWords(messages) {
  return messages.history.created;
}

test("the start of a channel says when and by whom it was created, in either language", () => {
  const now = new Date(2030, 11, 19, 9, 0);
  const release = channel("c-release", "release-2-4", { createdAt: new Date(2030, 11, 2, 12, 0).toISOString() });
  const jonas = { name: "Jonas Weber", status: "active", kind: "person" };
  const line = (creator) => creationLine(release, creator, creationWords(de), "de", now);
  assert.equal(line(jonas), "#release-2-4 wurde am 2. Dezember von Jonas Weber angelegt.");
  assert.equal(
    creationLine(release, jonas, creationWords(en), "en", now),
    "#release-2-4 was created by Jonas Weber on December 2.",
  );
  // A deactivated member still belongs to the Space; a bot is marked as one.
  assert.equal(line(CY), "#release-2-4 wurde am 2. Dezember von Cy angelegt.");
  const deploy = { name: "Deploy", status: "active", kind: "bot" };
  assert.equal(line(deploy), "#release-2-4 wurde am 2. Dezember von Deploy (Bot) angelegt.");
  assert.equal(
    creationLine(release, deploy, creationWords(en), "en", now),
    "#release-2-4 was created by Deploy (Bot) on December 2.",
  );
  // A year ago, with the year.
  const old = { ...release, createdAt: new Date(2029, 11, 2, 12, 0).toISOString() };
  assert.equal(
    creationLine(old, ADA, creationWords(de), "de", now),
    "#release-2-4 wurde am 2. Dezember 2029 von Ada angelegt.",
  );
});

test("without a creator one sees, the start of a channel names only the day; a direct message says nothing", () => {
  const now = new Date(2030, 11, 19, 9, 0);
  const createdAt = new Date(2030, 11, 2, 12, 0).toISOString();
  const main = channel("c-main", "general", { isMain: true, createdBy: null, createdAt });
  const words = creationWords(de);
  const dayOnly = "#general wurde am 2. Dezember angelegt.";
  // The main channel of a Space that predates channels, or a creator the reader may not see.
  assert.equal(creationLine(main, null, words, "de", now), dayOnly);
  assert.equal(creationLine(main, null, creationWords(en), "en", now), "#general was created on December 2.");
  // Whoever has left the Space, and a deleted account.
  assert.equal(creationLine(main, { name: "Ben", status: "removed", kind: "person" }, words, "de", now), dayOnly);
  assert.equal(creationLine(main, GONE, words, "de", now), dayOnly);
  assert.equal(creationLine(main, { name: "", status: "active", kind: "person" }, words, "de", now), dayOnly);
  assert.equal(creationLine(direct("d-1", [ADA, BEN], { createdAt }), BEN, words, "de", now), null);
  assert.equal(creationLine(direct("d-2", [ADA, BEN, CY], { createdAt }), BEN, words, "de", now), null);
});

test("whoever had read less than what expired is past it, and the counter counts what is left", () => {
  const before = { items: [channel("c1", "general", { lastSeq: 9, membership: { lastReadSeq: 2, unreadCount: 7 } })] };
  const after = withExpiry(before, "c1", 6);
  assert.equal(after.items[0].expiredSeq, 6);
  assert.equal(after.items[0].membership.lastReadSeq, 6);
  assert.equal(after.items[0].membership.unreadCount, 3);
  // Whoever had read further stays there, and an older event takes nothing back.
  const read = withReadState(after, "c1", 8);
  assert.equal(withExpiry(read, "c1", 7).items[0].membership.lastReadSeq, 8);
  assert.equal(withExpiry(after, "c1", 4).items[0].expiredSeq, 6);
  // Everything is gone, also what this client had not heard of.
  const all = withExpiry(before, "c1", 12).items[0];
  assert.deepEqual([all.lastSeq, all.membership.lastReadSeq, all.membership.unreadCount], [12, 12, 0]);
  assert.equal(withExpiry(before, "other", 6), before);
  assert.equal(withExpiry(undefined, "c1", 6), undefined);
});
