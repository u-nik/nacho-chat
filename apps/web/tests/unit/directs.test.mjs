import assert from "node:assert/strict";
import test from "node:test";
import {
  directEntries,
  heldOrder,
  keptDirects,
  lastLine,
  matchesNames,
  shownDirects,
  startDirect,
  withLastMessage,
} from "../../src/lib/directs.ts";

const OWN = { id: "own", name: "Ada", status: "active", kind: "human" };
const MIA = { id: "mia", name: "Mia Müller", status: "active", kind: "human" };
const LEO = { id: "leo", name: "Leo Çelik", status: "active", kind: "human" };
const GONE = { id: "gone", name: "", status: "removed", kind: "human" };

const NAMES = {
  member: (id) => ({ mia: "Mia Müller" })[id] ?? "unknown person",
  group: () => "unknown group",
  channel: () => "unknown channel",
};
const TEXTS = {
  own: "You:",
  by: ({ name }) => `${name}:`,
  forwarded: "Forwarded:",
  forwardedMessage: "Forwarded message",
  selfDeleting: "Self-deleting message",
  call: "Call",
  sharedScreen: "Screen sharing",
  deleted: "Message deleted",
  deletedAccount: "Deleted user",
};

function conversation(id, others = [MIA], more = {}) {
  return {
    id,
    kind: others.length > 1 ? "group_dm" : "dm",
    name: "",
    participants: [OWN, ...others],
    createdAt: "2026-12-01T10:00:00Z",
    lastSeq: 1,
    membership: { notificationLevel: "all", unreadCount: 0, mentionCount: 0 },
    ...more,
  };
}

function unread(id, unreadCount, mentionCount = 0, notificationLevel = "all") {
  return conversation(id, [MIA], { membership: { notificationLevel, unreadCount, mentionCount } });
}

function message(id, conversationId, more = {}) {
  return {
    id,
    conversationId,
    seq: 1,
    revision: 0,
    reactions: [],
    kind: "text",
    author: MIA,
    body: "Hello",
    mentions: [],
    attachments: [],
    createdAt: "2026-12-20T10:00:00Z",
    editedAt: null,
    deletedAt: null,
    ...more,
  };
}

const list = (...messages) => ({
  items: messages.map((entry) => ({ conversationId: entry.conversationId, lastMessage: entry })),
  nextCursor: null,
});
const ids = (entries) => entries.map((entry) => entry.conversation.id);
const text = (parts) => parts.map((part) => (part.kind === "text" ? part.text : `[${part.emoji.name}]`)).join("");
const line = (what, where = conversation("a")) => text(lastLine(what, where, OWN.id, NAMES, TEXTS));

test("the direct message in which something was said last comes first; channels are not among them", () => {
  const conversations = [
    conversation("a"),
    conversation("b"),
    { ...conversation("general"), kind: "public" },
    conversation("empty", [LEO], { createdAt: "2026-12-21T10:00:00Z", lastSeq: 0 }),
  ];
  const directs = list(
    message("1", "a", { createdAt: "2026-12-20T10:00:00.1Z" }),
    message("2", "b", { createdAt: "2026-12-20T10:00:00.100001Z" }),
  );
  // One without messages stands where it was created.
  assert.deepEqual(ids(directEntries(conversations, directs)), ["empty", "b", "a"]);
});

test("at the same moment the ID decides, as on the server: the later one first", () => {
  const directs = list(message("1", "a"), message("2", "c"), message("3", "b"));
  const entries = directEntries([conversation("a"), conversation("b"), conversation("c")], directs);
  assert.deepEqual(ids(entries), ["c", "b", "a"]);
});

test("a conversation the list does not know yet says nothing about its last message, an empty one does", () => {
  const entries = directEntries([conversation("a"), conversation("b", [LEO], { lastSeq: 0 })], list());
  assert.deepEqual(Object.fromEntries(entries.map((entry) => [entry.conversation.id, entry.last])), {
    a: undefined,
    b: null,
  });
});

const filter = { view: "all", query: "", openId: null, ownMemberId: OWN.id, deletedAccount: "Deleted user" };
const shown = (conversations, more) => ids(shownDirects(directEntries(conversations, list()), { ...filter, ...more }));

test("'Unread only' keeps what reports something: a muted conversation only for a mention", () => {
  const conversations = [
    unread("read", 0),
    unread("new", 2),
    unread("muted", 5, 0, "muted"),
    unread("mentioned", 5, 1, "muted"),
  ];
  assert.deepEqual(shown(conversations, { view: "unread" }).sort(), ["mentioned", "new"]);
  assert.equal(shown(conversations, { view: "all" }).length, 4);
});

test("'Unread only' keeps the open conversation, although it is read by then", () => {
  assert.deepEqual(shown([unread("read", 0), unread("open", 0)], { view: "unread", openId: "open" }), ["open"]);
});

test("the search finds names without their accents and capitals, in either spelling", () => {
  assert.equal(matchesNames(["Mia Müller"], "muller"), true);
  assert.equal(matchesNames(["Mia Mu\u0308ller"], "MÜLL"), true);
  assert.equal(matchesNames(["Leo Çelik"], "celik"), true);
  assert.equal(matchesNames(["Mia Müller"], "leo"), false);
  assert.equal(matchesNames(["Mia Müller"], "  "), true);
});

test("the search finds letters another keyboard lacks", () => {
  for (const [name, typed] of [
    ["Yılmaz Işık", "yilmaz isik"],
    ["Łukasz Weiß", "lukasz weiss"],
    ["Søren Ægir", "soren aegir"],
    ["Đorđe Þór", "dorde thor"],
    ["Ħal Ŧaŋa", "hal tana"],
  ]) {
    assert.equal(matchesNames([name], typed), true, typed);
    assert.equal(matchesNames([name], name), true, name);
    assert.equal(matchesNames([name], name.toUpperCase()), true, name.toUpperCase());
  }
});

test("each word of the search may be somebody else's name", () => {
  const conversations = [conversation("pair", [MIA]), conversation("group", [MIA, LEO]), conversation("gone", [GONE])];
  assert.deepEqual(shown(conversations, { query: "leo mia" }), ["group"]);
  assert.deepEqual(shown(conversations, { query: "müller" }).sort(), ["group", "pair"]);
  assert.deepEqual(shown(conversations, { query: "deleted" }), ["gone"]);
  // One's own name finds nobody but oneself.
  assert.deepEqual(shown(conversations, { query: "ada" }), []);
  assert.deepEqual(shown([conversation("self", [])], { query: "ada" }), ["self"]);
});

test("in the person's hand every entry stays where it is, and what is new comes last", () => {
  const known = new Set(["a", "b", "c", "d"]);
  assert.deepEqual(heldOrder(["a", "b", "c"], ["c", "d", "a"], known), ["a", "b", "c", "d"]);
  // A conversation that is gone does not stay.
  assert.deepEqual(heldOrder(["a", "x"], ["a"], known), ["a"]);
});

test("the view opens with the direct message opened last, otherwise with the first", () => {
  const entries = directEntries([conversation("a"), conversation("b")], list());
  assert.equal(startDirect(entries, "a"), "a");
  assert.equal(startDirect(entries, "left"), "b");
  assert.equal(startDirect(entries, null), "b");
  assert.equal(startDirect([], null), null);
});

test("an address keeps the list only if it has it", () => {
  assert.deepEqual(keptDirects({ directs: "unread", thread: "x" }), { directs: "unread" });
  assert.deepEqual(keptDirects({ thread: "x" }), {});
});

test("one's own message begins with 'You:', in a group anybody's with their name", () => {
  const group = conversation("g", [MIA, LEO]);
  assert.equal(line(message("1", "a")), "Hello");
  assert.equal(line(message("1", "a", { author: OWN })), "You: Hello");
  assert.equal(line(message("1", "g"), group), "Mia Müller: Hello");
  assert.equal(line(message("1", "g", { author: OWN }), group), "You: Hello");
  assert.equal(line(message("1", "g", { author: GONE }), group), "Deleted user: Hello");
});

test("the text shows names, the emoji of the Space and no line breaks", () => {
  const PARTY = "44444444-4444-4444-8444-444444444444";
  const body = `**Hi**\n\n<:${PARTY}> there`;
  assert.equal(line(message("1", "a", { body, customEmoji: [{ id: PARTY, name: "party" }] })), "Hi [party] there");
});

test("a message without text names its files", () => {
  const clip = { name: "audio-2026-12-28-10-15-03.m4a", media: { kind: "audio", durationMs: 4000 } };
  assert.equal(line(message("1", "a", { body: "", attachments: [clip] })), "audio-2026-12-28-10-15-03.m4a");
  const attachments = [{ name: "plan.pdf" }, { name: "photo.jpg" }];
  assert.equal(line(message("1", "a", { body: "", attachments })), "plan.pdf, photo.jpg");
  assert.equal(line(message("1", "a", { body: "", attachments, author: OWN })), "You: plan.pdf, photo.jpg");
});

test("a forwarded message says so, unless it comes with a comment", () => {
  const forwarded = { kind: "text", body: "The plan", mentions: [], attachments: [], author: LEO };
  assert.equal(line(message("1", "a", { body: "", forwarded })), "Forwarded: The plan");
  assert.equal(line(message("1", "a", { body: "", forwarded, author: OWN })), "You: Forwarded: The plan");
  assert.equal(line(message("1", "a", { body: "Look", forwarded })), "Look");
  const file = { ...forwarded, body: "", attachments: [{ name: "plan.pdf" }] };
  assert.equal(line(message("1", "a", { body: "", forwarded: file })), "Forwarded: plan.pdf");
  assert.equal(line(message("1", "a", { body: "", forwarded: { ...forwarded, body: "" } })), "Forwarded message");
});

test("a message of nothing but signs of the formatting shows what was typed", () => {
  for (const body of ["-", "*", "1.", "---"]) {
    assert.equal(line(message("1", "a", { body })), body);
  }
  const forwarded = { kind: "text", body: "-", mentions: [], attachments: [], author: LEO };
  assert.equal(line(message("1", "a", { body: "", forwarded })), "Forwarded: -");
  // With a file, that says more.
  assert.equal(line(message("1", "a", { body: "-", attachments: [{ name: "plan.pdf" }] })), "plan.pdf");
});

test("a call, an action and a message deleted meanwhile", () => {
  assert.equal(line(message("1", "a", { kind: "call", body: "" })), "Call");
  const shared = { kind: "call", body: "", call: { startedWith: "screen" } };
  assert.equal(line(message("1", "a", shared)), "Screen sharing");
  assert.equal(line(message("1", "a", { kind: "action", body: "waves" })), "Mia Müller waves");
  assert.equal(line(message("1", "a", { kind: "action", body: "-" })), "Mia Müller -");
  assert.equal(line(message("1", "a", { body: "", deletedAt: "2026-12-20T11:00:00Z" })), "Message deleted");
});

const last = (directs, id) => directs.items.find((entry) => entry.conversationId === id)?.lastMessage?.id;

test("a new message is the last one of its conversation", () => {
  const before = list(message("1", "a"), message("2", "b"));
  const { list: after, reload } = withLastMessage(before, message("3", "a", { seq: 2 }), true);
  assert.equal(last(after, "a"), "3");
  assert.equal(last(after, "b"), "2");
  assert.equal(reload, false);
});

test("an older one changes nothing, nor does one of a channel", () => {
  const before = list(message("5", "a", { seq: 5 }));
  assert.equal(withLastMessage(before, message("3", "a", { seq: 3, body: "Edited" }), true).list, before);
  assert.equal(withLastMessage(before, message("9", "general"), false).list, before);
});

test("a message of a direct message that the list lacks adds it", () => {
  const { list: after } = withLastMessage(list(), message("1", "new"), true);
  assert.equal(last(after, "new"), "1");
});

test("an edit shows, an older state of the same message does not", () => {
  const before = list(message("1", "a", { revision: 2, body: "Second" }));
  const edited = withLastMessage(before, message("1", "a", { revision: 3, body: "Third" }), true);
  assert.equal(edited.list.items[0].lastMessage.body, "Third");
  assert.equal(withLastMessage(before, message("1", "a", { revision: 1, body: "First" }), true).list, before);
});

test("once the last message is deleted, only the server knows which one is the last", () => {
  const deleted = message("1", "a", { revision: 1, body: "", deletedAt: "2026-12-20T11:00:00Z" });
  assert.equal(withLastMessage(list(message("1", "a")), deleted, true).reload, true);
  // One before it goes without a trace.
  const before = list(message("2", "a", { seq: 2 }));
  assert.deepEqual(withLastMessage(before, deleted, true), { list: before, reload: false });
});

test("the line of a message that deletes itself says that and nothing of the text, with who sent it", () => {
  const selfDeleting = { readableSeconds: 600, endsAt: "2026-12-27T10:00:00Z" };
  assert.equal(line(message("1", "a", { body: "", selfDeleting })), "Self-deleting message");
  assert.equal(line(message("1", "a", { author: OWN, body: "", selfDeleting })), "You: Self-deleting message");
});
