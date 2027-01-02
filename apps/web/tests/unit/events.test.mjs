import assert from "node:assert/strict";
import test from "node:test";
import { parseEvent } from "../../src/lib/realtime/events.ts";

function message(overrides = {}) {
  return {
    id: "n1",
    conversationId: "c1",
    seq: 7,
    clientId: "k1",
    author: { id: "m1", kind: "person", name: "Ada", avatarUrl: null, status: "active", guest: false },
    kind: "text",
    body: "Hallo",
    mentions: [],
    mentionsAll: false,
    groupMentions: [],
    reactions: [],
    threadRootId: null,
    conversationPlace: null,
    thread: null,
    attachments: [],
    previews: [],
    customEmoji: [],
    revision: 1,
    editedAt: null,
    deletedAt: null,
    createdAt: "2030-03-05T12:00:00Z",
    permalink: "https://app.example/s/space/c/c1/m/n1",
    label: null,
    via: null,
    pinned: null,
    priority: null,
    acknowledgement: null,
    actions: null,
    call: null,
    forwarded: null,
    selfDeleting: null,
    ...overrides,
  };
}

function parse(event) {
  return parseEvent(JSON.stringify(event));
}

test("reads the hello event and drops extra fields", () => {
  assert.deepEqual(parseEvent('{"type":"hello","build":"1.2.3","neu":true}'), { type: "hello", build: "1.2.3" });
});

test("unknown types are ignored", () => {
  assert.equal(parseEvent('{"type":"typing.started","spaceId":"s1","conversationId":"c1"}'), null);
  assert.equal(parseEvent('{"spaceId":"s1"}'), null);
});

test("broken and binary frames are ignored", () => {
  assert.equal(parseEvent("{"), null);
  assert.equal(parseEvent("null"), null);
  assert.equal(parseEvent("[]"), null);
  assert.equal(parseEvent(new ArrayBuffer(4)), null);
  assert.equal(parseEvent('{"type":"hello"}'), null);
});

test("resync and memberships.changed carry only their type", () => {
  assert.deepEqual(parse({ type: "resync", grund: "langsam" }), { type: "resync" });
  assert.deepEqual(parse({ type: "memberships.changed" }), { type: "memberships.changed" });
});

test("a new or changed message arrives complete and without extra fields", () => {
  for (const type of ["message.created", "message.updated"]) {
    const event = parse({
      type,
      spaceId: "s1",
      conversationId: "c1",
      message: { ...message(), starred: true, author: { id: "m1", name: "Ada", status: "active", avatar: "x" } },
      extra: 1,
    });
    assert.deepEqual(event, { type, spaceId: "s1", conversationId: "c1", message: message() });
  }
});

test("a message names the application that wrote it; one of a server of the previous release names none", () => {
  const arrived = (overrides) =>
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: message(overrides) }).message.via;
  assert.equal(arrived({ via: "Claude" }), "Claude");
  assert.equal(arrived({ via: undefined }), null);
  assert.equal(arrived({ via: 7 }), null);
});

test("a deleted message arrives with empty text and a timestamp, a deleted account without a name", () => {
  const deleted = message({
    body: "",
    deletedAt: "2030-03-05T12:05:00Z",
    author: { id: "m1", kind: "person", name: "", avatarUrl: null, status: "removed", guest: false },
  });
  const event = parse({ type: "message.updated", spaceId: "s1", conversationId: "c1", message: deleted });
  assert.deepEqual(event?.message, deleted);
});

test("what came with threads, reactions, mentions, groups, files, pins, link previews, labels, buttons, emoji of the space, calls, forwarding and priorities may be missing: an older server does not send it", () => {
  const {
    kind,
    mentions,
    mentionsAll,
    groupMentions,
    reactions,
    threadRootId,
    thread,
    attachments,
    previews,
    customEmoji,
    revision,
    label,
    pinned,
    actions,
    call,
    ...old
  } = message();
  const event = parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: old });
  assert.deepEqual(event?.message, message());
});

test("an author keeps the mark of a bot; a server that names no kind sends a person", () => {
  const shown = (author) =>
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: message({ author }) })?.message
      .author.kind;
  assert.equal(shown({ id: "m1", kind: "bot", name: "Deploy", avatarUrl: null, status: "active" }), "bot");
  for (const kind of [undefined, "person", "robot", 1]) {
    assert.equal(shown({ id: "m1", kind, name: "Ada", avatarUrl: null, status: "active" }), "person");
  }
});

test("a message names the groups it mentions with their handle; what cannot be read of them is dropped", () => {
  const design = { id: "g1", handle: "design" };
  const named = message({ groupMentions: [design] });
  assert.deepEqual(
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: named })?.message,
    named,
  );
  const odd = message({ groupMentions: [{ ...design, name: "Design" }, { id: "g2" }, { id: "", handle: "x" }, "g3"] });
  assert.deepEqual(
    parse({ type: "message.updated", spaceId: "s1", conversationId: "c1", message: odd })?.message.groupMentions,
    [design],
  );
  assert.deepEqual(
    parse({ type: "message.updated", spaceId: "s1", conversationId: "c1", message: message({ groupMentions: 5 }) })
      ?.message.groupMentions,
    [],
  );
});

test("a member carries the URL of its picture; if the server names none, it has none", () => {
  const address = "/api/v1/spaces/s1/members/m1/avatar?v=b1";
  const shown = (author) =>
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: message({ author }) })?.message
      .author;
  assert.deepEqual(shown({ id: "m1", name: "Ada", avatarUrl: address, status: "active" }), {
    id: "m1",
    kind: "person",
    name: "Ada",
    avatarUrl: address,
    status: "active",
    guest: false,
  });
  // An older server does not know the field; what is not a URL counts as none.
  for (const avatarUrl of [undefined, null, 7, { url: address }]) {
    assert.equal(shown({ id: "m1", name: "Ada", avatarUrl, status: "active" })?.avatarUrl, null);
  }
});

test("a member says whether they are a guest; an older server does not, and then nobody is one", () => {
  const shown = (author) =>
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: message({ author }) })?.message
      .author.guest;
  assert.equal(shown({ id: "m1", name: "Ada", avatarUrl: null, status: "active", guest: true }), true);
  for (const guest of [false, undefined, "ja", 1, null]) {
    assert.equal(shown({ id: "m1", name: "Ada", avatarUrl: null, status: "active", guest }), false, String(guest));
  }
});

test("a message carries its kind, whom it mentions, its reactions, its thread and its revision", () => {
  const bo = {
    id: "m2",
    kind: "person",
    name: "Bo",
    avatarUrl: "/api/v1/spaces/s1/members/m2/avatar?v=b2",
    status: "active",
    guest: true,
  };
  const full = message({
    kind: "action",
    mentions: [bo],
    mentionsAll: true,
    reactions: [
      { emoji: "👍", count: 2 },
      { emoji: "🎉", count: 1 },
    ],
    thread: { replyCount: 3, lastReplySeq: 3, lastReplyAt: "2030-03-05T12:10:00Z", participants: [bo] },
    revision: 6,
  });
  const event = parse({ type: "message.updated", spaceId: "s1", conversationId: "c1", message: full });
  assert.deepEqual(event?.message, full);
  // A reply names its root message.
  const reply = parse({
    type: "message.created",
    spaceId: "s1",
    conversationId: "c1",
    message: message({ id: "n2", seq: 1, threadRootId: "n1" }),
  });
  assert.equal(reply?.message.threadRootId, "n1");
});

function attachment(overrides = {}) {
  return {
    id: "f1",
    name: "foto.png",
    size: 2048,
    mediaType: "image/png",
    status: "released",
    unscanned: false,
    url: "/api/v1/spaces/s1/files/f1/content",
    image: { width: 1600, height: 1200 },
    thumbnail: { url: "/api/v1/spaces/s1/files/f1/content?variant=thumbnail", width: 720, height: 540 },
    media: null,
    createdAt: "2030-03-05T11:59:00Z",
    ...overrides,
  };
}

test("a message carries its files with status, URL and preview image", () => {
  const files = [
    attachment(),
    attachment({ id: "f2", name: "bericht.pdf", mediaType: "application/pdf", image: null, thumbnail: null }),
    attachment({ id: "f3", status: "scanning", url: null, image: null, thumbnail: null }),
    attachment({ id: "f4", status: "blocked", url: null, image: null, thumbnail: null }),
    attachment({ id: "f5", unscanned: true, image: null, thumbnail: null }),
  ];
  const event = parse({
    type: "message.updated",
    spaceId: "s1",
    conversationId: "c1",
    message: message({ body: "", attachments: files.map((file) => ({ ...file, checksum: "x" })) }),
  });
  assert.deepEqual(event?.message.attachments, files);
});

test("a file that cannot be read is dropped; so is a partial preview image, but not the file", () => {
  const event = parse({
    type: "message.updated",
    spaceId: "s1",
    conversationId: "c1",
    message: message({
      attachments: [
        attachment({ id: "" }),
        attachment({ id: "f2", status: "quarantined" }),
        attachment({ id: "f3", size: -1 }),
        "f4",
        attachment({ id: "f5", thumbnail: { url: "/x", width: 0, height: 10 }, image: { width: "breit" } }),
        attachment({ id: "f6", mediaType: undefined, unscanned: "ja", url: 7 }),
      ],
    }),
  });
  assert.deepEqual(event?.message.attachments, [
    attachment({ id: "f5", thumbnail: null, image: null }),
    attachment({ id: "f6", mediaType: "application/octet-stream", unscanned: false, url: null }),
  ]);
  assert.deepEqual(
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: message({ attachments: "viele" }) })
      ?.message.attachments,
    [],
  );
});

test("a clip carries what its player is laid out with; an older server's file has none", () => {
  const sound = { kind: "audio", durationMs: 4200, width: null, height: null };
  const picture = { kind: "video", durationMs: null, width: 1280, height: 720 };
  const { media: _, ...older } = attachment({ id: "f3" });
  const event = parse({
    type: "message.created",
    spaceId: "s1",
    conversationId: "c1",
    message: message({
      attachments: [
        attachment({ id: "f1", media: { ...sound, codec: "opus" } }),
        attachment({ id: "f2", media: picture }),
        older,
        attachment({ id: "f4", media: { kind: "film", durationMs: 1 } }),
        attachment({ id: "f5", media: { kind: "video", durationMs: -1, width: "breit", height: 720 } }),
      ],
    }),
  });
  assert.deepEqual(
    event?.message.attachments.map((file) => file.media),
    [sound, picture, null, null, { kind: "video", durationMs: null, width: null, height: null }],
  );
});

test("what is wrong with the new fields of a message is dropped, not the message", () => {
  const odd = message({
    kind: "poll",
    mentions: [{ id: "m2", name: "Bo", status: "active" }, { id: "m3" }, "m4"],
    mentionsAll: "ja",
    reactions: [{ emoji: "👍", count: 2, reacted: true }, { emoji: "", count: 1 }, { emoji: "🎉", count: 0 }, null],
    thread: { replyCount: 0 },
    threadRootId: 5,
    revision: 0,
  });
  const event = parse({ type: "message.updated", spaceId: "s1", conversationId: "c1", message: odd });
  assert.deepEqual(
    event?.message,
    message({
      mentions: [{ id: "m2", kind: "person", name: "Bo", avatarUrl: null, status: "active", guest: false }],
      // No event says whether one reacted oneself: it goes to everyone.
      reactions: [{ emoji: "👍", count: 2 }],
    }),
  );
});

test("a message carries its priority and how many have acknowledged it, never whether one has oneself", () => {
  const base = { type: "message.updated", spaceId: "s1", conversationId: "c1" };
  const read = (overrides) => parse({ ...base, message: message(overrides) })?.message;
  const urgent = read({
    priority: "urgent",
    acknowledgement: { count: 2, acknowledged: true, acknowledgedAt: "2030-03-05T12:00:00Z" },
  });
  assert.equal(urgent?.priority, "urgent");
  assert.deepEqual(urgent?.acknowledgement, { count: 2 });
  assert.deepEqual(read({ acknowledgement: { count: 0 } })?.acknowledgement, { count: 0 });
  // A level of a later release shows as standard; a number that is none asks for nothing.
  assert.equal(read({ priority: "critical" })?.priority, null);
  for (const broken of [{ count: -1 }, { count: "2" }, {}, [], 2]) {
    assert.equal(read({ acknowledgement: broken })?.acknowledgement, null);
  }
});

test("message.updated names the acknowledgement that triggered it", () => {
  const base = { type: "message.updated", spaceId: "s1", conversationId: "c1", message: message() };
  const given = { memberId: "m2", added: true, acknowledgedAt: "2030-03-05T12:00:00Z" };
  assert.deepEqual(parse({ ...base, acknowledgement: { ...given, more: 1 } }), { ...base, acknowledgement: given });
  const back = { memberId: "m2", added: false };
  assert.deepEqual(parse({ ...base, acknowledgement: back }), { ...base, acknowledgement: back });
  for (const broken of [null, { memberId: "m2" }, { added: true }, { memberId: "", added: true }, "m2"]) {
    assert.deepEqual(parse({ ...base, acknowledgement: broken }), base);
  }
});

test("message.updated names the reaction that triggered it", () => {
  const base = { type: "message.updated", spaceId: "s1", conversationId: "c1", message: message() };
  const reaction = { emoji: "👍", memberId: "m2", added: true };
  assert.deepEqual(parse({ ...base, reaction: { ...reaction, mehr: 1 } }), { ...base, reaction });
  assert.deepEqual(parse({ ...base, reaction: { ...reaction, added: false } })?.reaction, {
    ...reaction,
    added: false,
  });
  for (const broken of [{ emoji: "👍", memberId: "m2" }, { emoji: "", memberId: "m2", added: true }, "👍", null]) {
    assert.deepEqual(parse({ ...base, reaction: broken }), base);
  }
});

test("a message posted through a webhook keeps its label; one without a name or an emoji has none", () => {
  const shown = (label) =>
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: message({ label }) })?.message.label;
  assert.deepEqual(shown({ name: "CI", emoji: "🚀", extra: 1 }), { name: "CI", emoji: "🚀" });
  assert.deepEqual(shown({ name: "CI" }), { name: "CI" });
  assert.deepEqual(shown({ emoji: "🚀", name: 5 }), { emoji: "🚀" });
  for (const none of [null, "CI", {}, { name: "", emoji: "" }, { name: 1, emoji: true }]) {
    assert.equal(shown(none), null);
  }
});

test("a pinned message names who pinned it and when; a pin that cannot be read counts as none", () => {
  const bo = { id: "m2", kind: "person", name: "Bo", avatarUrl: null, status: "active", guest: false };
  const pin = { by: bo, at: "2030-03-05T12:20:00Z" };
  const shown = (pinned) =>
    parse({ type: "message.updated", spaceId: "s1", conversationId: "c1", message: message({ pinned }) })?.message
      .pinned;
  assert.deepEqual(shown({ ...pin, extra: 1 }), pin);
  assert.deepEqual(shown({ ...pin, by: { ...bo, name: "" } }), { ...pin, by: { ...bo, name: "" } });
  for (const broken of [true, "m2", { by: bo }, { at: pin.at }, { by: { id: "m2" }, at: pin.at }, { by: bo, at: 5 }]) {
    assert.equal(shown(broken), null);
  }
});

test("message.updated names the pin that triggered it, with the conversation's number of pins", () => {
  const base = { type: "message.updated", spaceId: "s1", conversationId: "c1", message: message() };
  const pin = { memberId: "m2", added: true, pinCount: 3 };
  assert.deepEqual(parse({ ...base, pin: { ...pin, mehr: 1 } }), { ...base, pin });
  assert.deepEqual(parse({ ...base, pin: { ...pin, added: false, pinCount: 0 } })?.pin, {
    ...pin,
    added: false,
    pinCount: 0,
  });
  const reaction = { emoji: "👍", memberId: "m2", added: true };
  assert.deepEqual(parse({ ...base, reaction, pin }), { ...base, reaction, pin });
  for (const broken of [
    { memberId: "m2", added: true },
    { memberId: "", added: true, pinCount: 1 },
    { memberId: "m2", added: "ja", pinCount: 1 },
    { memberId: "m2", added: true, pinCount: -1 },
    { memberId: "m2", added: true, pinCount: 1.5 },
    "m2",
    null,
  ]) {
    assert.deepEqual(parse({ ...base, pin: broken }), base);
  }
});

test("threads.changed names Space, conversation and root message", () => {
  const event = { type: "threads.changed", spaceId: "s1", conversationId: "c1", messageId: "n1" };
  assert.deepEqual(parse({ ...event, unread: 2 }), event);
  assert.equal(parse({ ...event, messageId: undefined }), null);
  assert.equal(parse({ ...event, conversationId: "" }), null);
  assert.equal(parse({ ...event, spaceId: 5 }), null);
});

test("threads.changed without a thread is about all of the Space; half a thread is none", () => {
  const event = { type: "threads.changed", spaceId: "s1" };
  assert.deepEqual(parse({ ...event, more: 1 }), event);
  assert.equal(parse({ type: "threads.changed" }), null);
  assert.equal(parse({ ...event, messageId: "n1" }), null);
  assert.equal(parse({ ...event, conversationId: "c1" }), null);
  assert.equal(parse({ ...event, conversationId: null, messageId: null }), null);
});

test("a message must not lack any required field", () => {
  const broken = [
    message({ id: "" }),
    message({ seq: 0 }),
    message({ seq: 1.5 }),
    message({ seq: "7" }),
    message({ clientId: undefined }),
    message({ body: null }),
    message({ editedAt: 5 }),
    message({ deletedAt: undefined }),
    message({ createdAt: null }),
    message({ permalink: undefined }),
    message({ author: null }),
    message({ author: { id: "m1", name: "Ada", status: "unbekannt" } }),
    message({ author: { id: "", name: "Ada", status: "active" } }),
    message({ author: { id: "m1", status: "active" } }),
    null,
    "text",
  ];
  for (const entry of broken) {
    assert.equal(parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: entry }), null);
  }
  assert.equal(parse({ type: "message.created", conversationId: "c1", message: message() }), null);
  assert.equal(parse({ type: "message.created", spaceId: "s1", message: message() }), null);
});

test("a message belongs to the conversation the event reports it for", () => {
  const event = { type: "message.created", spaceId: "s1", conversationId: "c2", message: message() };
  assert.equal(parse(event), null);
});

test("conversation.changed names Space and conversation", () => {
  assert.deepEqual(parse({ type: "conversation.changed", spaceId: "s1", conversationId: "c1", name: "neu" }), {
    type: "conversation.changed",
    spaceId: "s1",
    conversationId: "c1",
  });
  assert.equal(parse({ type: "conversation.changed", spaceId: "s1" }), null);
  assert.equal(parse({ type: "conversation.changed", conversationId: "c1" }), null);
});

test("workflows.changed names Space and conversation, nothing of the workflows", () => {
  const event = { type: "workflows.changed", spaceId: "s1", conversationId: "c1" };
  assert.deepEqual(parse({ ...event, workflowId: "w1", name: "Gruß" }), event);
  for (const field of ["spaceId", "conversationId"]) {
    assert.equal(parse({ ...event, [field]: undefined }), null);
    assert.equal(parse({ ...event, [field]: "" }), null);
  }
});

test("conversation-links.changed names Space and conversation, nothing of the links", () => {
  const event = { type: "conversation-links.changed", spaceId: "s1", conversationId: "c1" };
  assert.deepEqual(parse({ ...event, linkId: "l1", title: "Handbuch" }), event);
  for (const field of ["spaceId", "conversationId"]) {
    assert.equal(parse({ ...event, [field]: undefined }), null);
    assert.equal(parse({ ...event, [field]: "" }), null);
  }
});

test("read.updated carries the read state, including the one before the first message", () => {
  const event = { type: "read.updated", spaceId: "s1", conversationId: "c1", lastReadSeq: 0 };
  assert.deepEqual(parse({ ...event, unreadCount: 3 }), event);
  assert.deepEqual(parse({ ...event, lastReadSeq: 12 })?.lastReadSeq, 12);
  // A newer server also sends how many mentions the member still has after that.
  assert.deepEqual(parse({ ...event, mentionCount: 2 }), { ...event, mentionCount: 2 });
  assert.deepEqual(parse({ ...event, mentionCount: -1 }), event);
  assert.equal(parse({ ...event, lastReadSeq: -1 }), null);
  assert.equal(parse({ ...event, lastReadSeq: "3" }), null);
  assert.equal(parse({ type: "read.updated", spaceId: "s1", conversationId: "c1" }), null);
});

test("seen.updated says who has seen the person's own messages up to where", () => {
  const event = { type: "seen.updated", spaceId: "s1", conversationId: "c1", memberId: "m2", lastSeenSeq: 4 };
  assert.deepEqual(parse({ ...event, more: true }), event);
  // It is always about a message.
  assert.equal(parse({ ...event, lastSeenSeq: 0 }), null);
  assert.equal(parse({ ...event, memberId: "" }), null);
  assert.equal(parse({ ...event, conversationId: undefined }), null);
});

test("typing names who types where; without a thread and without stopped, the conversation's composer applies", () => {
  const event = { type: "typing", spaceId: "s1", conversationId: "c1", member: { id: "m1", name: "Ada" } };
  assert.deepEqual(parse({ ...event, member: { ...event.member, avatar: "x" }, mehr: true }), {
    ...event,
    threadRootId: null,
    stopped: false,
  });
  assert.deepEqual(parse({ ...event, threadRootId: "n1", stopped: true }), {
    ...event,
    threadRootId: "n1",
    stopped: true,
  });
  assert.equal(parse({ ...event, member: { id: "m1" } }), null);
  assert.equal(parse({ ...event, member: { id: "", name: "Ada" } }), null);
  assert.equal(parse({ ...event, member: null }), null);
  assert.equal(parse({ ...event, conversationId: undefined }), null);
  assert.equal(parse({ ...event, spaceId: undefined }), null);
});

test("presence names the status of members of a Space; an unknown status is dropped", () => {
  const event = {
    type: "presence",
    spaceId: "s1",
    members: [
      { memberId: "m1", status: "online", seit: "eben" },
      { memberId: "m2", status: "away", notificationsPaused: true, pausedUntil: "2030-03-05T12:00:00Z" },
      { memberId: "m3", status: "offline", notificationsPaused: "yes" },
      { memberId: "m4", status: "busy" },
      { memberId: "", status: "online" },
      null,
    ],
  };
  assert.deepEqual(parse(event), {
    type: "presence",
    spaceId: "s1",
    members: [
      { memberId: "m1", status: "online" },
      { memberId: "m2", status: "away", notificationsPaused: true },
      { memberId: "m3", status: "offline" },
    ],
  });
  assert.deepEqual(parse({ ...event, members: [] }), { type: "presence", spaceId: "s1", members: [] });
  assert.equal(parse({ ...event, members: "alle" }), null);
  assert.equal(parse({ ...event, spaceId: undefined }), null);
});

test("quiet.changed carries nothing: the account loads again", () => {
  assert.deepEqual(parse({ type: "quiet.changed", pausedUntil: "2030-03-05T12:00:00Z" }), {
    type: "quiet.changed",
  });
});

test("notification.created names the message and the reason; an unknown reason counts as the most general one", () => {
  const event = { type: "notification.created", spaceId: "s1", conversationId: "c1", messageId: "n1", kind: "mention" };
  assert.deepEqual(parse({ ...event, body: "geheim" }), event);
  for (const kind of ["mention", "thread", "direct", "message", "reminder", "keyword"]) {
    assert.equal(parse({ ...event, kind }).kind, kind);
  }
  // A newer server knows reasons this tab does not know: it is reported anyway.
  assert.equal(parse({ ...event, kind: "birthday" }).kind, "message");
  assert.equal(parse({ ...event, kind: undefined }).kind, "message");
  for (const field of ["spaceId", "conversationId", "messageId"]) {
    assert.equal(parse({ ...event, [field]: undefined }), null);
    assert.equal(parse({ ...event, [field]: "" }), null);
    assert.equal(parse({ ...event, [field]: 7 }), null);
  }
});

test("a reminder names its moment, which tells it from the next one about the same message", () => {
  const event = {
    type: "notification.created",
    spaceId: "s1",
    conversationId: "c1",
    messageId: "n1",
    kind: "reminder",
    createdAt: "2030-03-05T12:00:00Z",
  };
  assert.deepEqual(parse(event), event);
  assert.equal("createdAt" in parse({ ...event, createdAt: 7 }), false);
});

test("file.blocked names the file and, where it still exists, the conversation", () => {
  const event = { type: "file.blocked", spaceId: "s1", fileId: "f1" };
  // The client does not accept whatever else the event carries: it loads the name with the file.
  assert.deepEqual(parse({ ...event, conversationId: "c1", name: "eicar.com", signature: "Eicar" }), {
    ...event,
    conversationId: "c1",
  });
  // Every file belongs to a conversation; if that is deleted, it is missing from the event.
  assert.deepEqual(parse(event), event);
  assert.deepEqual(parse({ ...event, conversationId: "" }), event);
  for (const field of ["spaceId", "fileId"]) {
    assert.equal(parse({ ...event, [field]: undefined }), null);
    assert.equal(parse({ ...event, [field]: "" }), null);
  }
});

test("events of a Space name it", () => {
  for (const type of [
    "conversations.changed",
    "space.changed",
    "members.changed",
    "scheduled.changed",
    "saved.changed",
    "keywords.changed",
    "groups.changed",
    "commands.changed",
    "emoji.changed",
    "domains.changed",
  ]) {
    assert.deepEqual(parse({ type, spaceId: "s1", mehr: true }), { type, spaceId: "s1" });
    assert.equal(parse({ type }), null);
    assert.equal(parse({ type, spaceId: "" }), null);
    assert.equal(parse({ type, spaceId: 5 }), null);
  }
});

test("drafts.changed names the place and its version, never the text", () => {
  const parsed = { type: "drafts.changed", spaceId: "s1", conversationId: "c1", threadRootId: "n1", version: "v1" };
  assert.deepEqual(parse({ ...parsed, text: "geheim" }), parsed);
  assert.deepEqual(parse({ ...parsed, threadRootId: null, version: null }), {
    ...parsed,
    threadRootId: null,
    version: null,
  });
  assert.equal(parse({ ...parsed, spaceId: undefined }), null);
  assert.equal(parse({ ...parsed, conversationId: "" }), null);
});

test("member.updated names the Space and the member, nothing of their name or picture", () => {
  assert.deepEqual(parse({ type: "member.updated", spaceId: "s1", memberId: "m1", name: "Ada" }), {
    type: "member.updated",
    spaceId: "s1",
    memberId: "m1",
  });
  assert.equal(parse({ type: "member.updated", spaceId: "s1" }), null);
  assert.equal(parse({ type: "member.updated", memberId: "m1" }), null);
  assert.equal(parse({ type: "member.updated", spaceId: "s1", memberId: "" }), null);
});

test("invitations.changed names the Space whose invitations changed, or none for the person's own", () => {
  assert.deepEqual(parse({ type: "invitations.changed", spaceId: "s1", extra: 1 }), {
    type: "invitations.changed",
    spaceId: "s1",
  });
  assert.deepEqual(parse({ type: "invitations.changed" }), { type: "invitations.changed" });
  assert.equal(parse({ type: "invitations.changed", spaceId: "" }), null);
  assert.equal(parse({ type: "invitations.changed", spaceId: 5 }), null);
});

test("a message carries its link previews; one that cannot be read is dropped, a partial picture too", () => {
  const preview = (overrides = {}) => ({
    position: 0,
    url: "https://example.com/a",
    host: "example.com",
    title: "A page",
    description: "About it",
    siteName: "Example",
    image: { url: "/api/v1/spaces/s1/conversations/c1/messages/n1/previews/0/image?v=ab", width: 720, height: 378 },
    ...overrides,
  });
  const event = parse({
    type: "message.updated",
    spaceId: "s1",
    conversationId: "c1",
    message: message({
      previews: [
        { ...preview(), extra: true },
        preview({ position: 1, image: { url: "/x", width: 0, height: 10 } }),
        preview({ position: -1 }),
        preview({ position: 2, title: 7 }),
        "https://example.com/b",
      ],
    }),
  });
  assert.deepEqual(event?.message.previews, [preview(), preview({ position: 1, image: null })]);
  assert.deepEqual(
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: message({ previews: "keine" }) })
      ?.message.previews,
    [],
  );
});

test("somebody of another space keeps their kind and the name of their space, wherever a message names them", () => {
  const eve = { id: "m5", kind: "external", name: "Eve", avatarUrl: null, status: "active", guest: false };
  const shown = { ...eve, externalSpace: "Acme" };
  const named = message({
    author: { ...eve, externalSpace: "Acme" },
    mentions: [{ ...eve, externalSpace: "Acme" }],
    thread: {
      replyCount: 1,
      lastReplySeq: 9,
      lastReplyAt: "2030-03-05T12:01:00Z",
      participants: [{ ...eve, externalSpace: "Acme" }],
    },
    pinned: { by: { ...eve, externalSpace: "Acme" }, at: "2030-03-05T12:02:00Z" },
  });
  const parsed = parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: named })?.message;
  assert.deepEqual(parsed?.author, shown);
  assert.deepEqual(parsed?.mentions, [shown]);
  assert.deepEqual(parsed?.thread?.participants, [shown]);
  assert.deepEqual(parsed?.pinned?.by, shown);
  // Without the name of their space they are still somebody of another space.
  for (const externalSpace of [undefined, null, 7]) {
    const author = parse({
      type: "message.updated",
      spaceId: "s1",
      conversationId: "c1",
      message: message({ author: { ...eve, externalSpace } }),
    })?.message.author;
    assert.deepEqual(author, { ...eve, externalSpace: null }, String(externalSpace));
  }
  // Everybody of this space carries no such field, even if a server sent one.
  const ada = parse({
    type: "message.created",
    spaceId: "s1",
    conversationId: "c1",
    message: message({
      author: { id: "m1", kind: "person", name: "Ada", avatarUrl: null, status: "active", externalSpace: "Acme" },
    }),
  })?.message.author;
  assert.equal(ada !== undefined && "externalSpace" in ada, false);
});

test("somebody of an imported workspace stays marked as such", () => {
  const imported = { id: "m6", kind: "imported", name: "Finn", avatarUrl: null, status: "removed", guest: false };
  const named = message({ author: imported });
  const parsed = parse({ type: "message.updated", spaceId: "s1", conversationId: "c1", message: named })?.message;
  assert.deepEqual(parsed?.author, imported);
});

test("the status of a member comes with them wherever a message names them; what cannot be read leaves them without", () => {
  const ada = { id: "m1", kind: "person", name: "Ada", avatarUrl: null, status: "active", guest: false };
  const authorWith = (customStatus) =>
    parse({
      type: "message.created",
      spaceId: "s1",
      conversationId: "c1",
      message: message({ author: { ...ada, customStatus }, mentions: [{ ...ada, customStatus }] }),
    })?.message;
  const plain = { emoji: "🌴", text: "On vacation", expiresAt: "2030-03-06T00:00:00Z" };
  assert.deepEqual(authorWith({ ...plain, later: true })?.author, { ...ada, customStatus: plain });
  assert.deepEqual(authorWith(plain)?.mentions, [{ ...ada, customStatus: plain }]);
  const party = { id: "e1", name: "party", imageUrl: "/party", animationUrl: "/party/animation" };
  const own = { emoji: "<:e1>", customEmoji: party, text: "", expiresAt: null };
  assert.deepEqual(authorWith(own)?.author, { ...ada, customStatus: own });
  for (const broken of [undefined, null, "🌴", { text: "On vacation" }, { emoji: "", text: "" }, { emoji: "🌴" }]) {
    assert.deepEqual(authorWith(broken)?.author, ada, JSON.stringify(broken));
  }
});

test("a message carries its buttons with who may choose and the outcome; what cannot be read leaves it without", () => {
  const ben = { id: "m2", kind: "person", name: "Ben", avatarUrl: null, status: "active", guest: false };
  const open = {
    state: "open",
    buttons: [
      { id: "b1", label: "Approve", style: "primary" },
      { id: "b2", label: "Decline", style: "danger" },
    ],
    choosers: { everyone: false, members: [ben] },
    choice: null,
    expiresAt: "2030-03-12T12:00:00Z",
  };
  const shown = (actions) =>
    parse({ type: "message.updated", spaceId: "s1", conversationId: "c1", message: message({ actions }) })?.message
      .actions;
  assert.deepEqual(shown(open), open);
  const decided = { ...open, state: "decided", choice: { buttonId: "b1", member: ben, at: "2030-03-05T12:01:00Z" } };
  assert.deepEqual(shown(decided), decided);
  // A look this client does not know is shown plain; extra fields are dropped.
  assert.deepEqual(shown({ ...open, buttons: [{ id: "b1", label: "Ok", style: "glow", color: "red" }] })?.buttons, [
    { id: "b1", label: "Ok", style: "plain" },
  ]);
  // A state this client does not know, a decision without its choice, no buttons or a button without an ID: the message
  // shows its text.
  // A form says so; a server before forms sends no kind, and its buttons decide by themselves.
  assert.deepEqual(shown({ ...open, kind: "form" }), { ...open, kind: "form" });
  assert.deepEqual(shown({ ...open, kind: "buttons" }), { ...open, kind: "buttons" });
  assert.equal(shown(open)?.kind, undefined);
  for (const odd of [
    { ...open, kind: "poll" },
    { ...open, state: "voting" },
    { ...open, state: "decided" },
    { ...open, buttons: [] },
    { ...open, buttons: [{ label: "Ok" }] },
    { ...open, choosers: null },
    { ...open, expiresAt: 5 },
    "buttons",
  ]) {
    assert.equal(shown(odd), null);
  }
});

test("a message names the emoji of the space it shows; what cannot be read of them is dropped, not the message", () => {
  const parrot = {
    id: "e1",
    name: "parrot",
    imageUrl: "/emoji/e1/image?v=i1",
    animationUrl: "/emoji/e1/animation?v=i1",
  };
  const taco = { id: "e5", name: "taco", imageUrl: "/emoji/e5/image?v=i5" };
  const event = parse({
    type: "message.created",
    spaceId: "s1",
    conversationId: "c1",
    message: message({
      body: "look <:e1> <:e5>",
      customEmoji: [
        { ...parrot, extra: true },
        { id: "e2", name: "" },
        { id: "e3", name: "x", imageUrl: 5 },
        "e4",
        taco,
        { ...taco, animationUrl: 5 },
      ],
    }),
  });
  // A server before animated emoji names no animation: the emoji stands still, as it does with null.
  const still = { ...taco, animationUrl: null };
  assert.deepEqual(event?.message.customEmoji, [parrot, still, still]);
  assert.deepEqual(
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: message({ customEmoji: "none" }) })
      ?.message.customEmoji,
    [],
  );
});

const CALL = {
  id: "k1",
  conversationId: "c1",
  messageId: "n1",
  startedWith: "screen",
  startedAt: "2030-03-05T12:00:00Z",
  endedAt: null,
  people: 2,
  present: [{ id: "m1", kind: "person", name: "Ada", avatarUrl: null, status: "active", guest: false }],
};

test("the entry of a call carries the call: who is in it, or how long it took and how many took part", () => {
  const entry = message({ kind: "call", body: "", call: CALL });
  assert.deepEqual(
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: entry })?.message,
    entry,
  );
  const ended = message({ kind: "call", body: "", call: { ...CALL, endedAt: "2030-03-05T12:12:00Z", present: [] } });
  assert.deepEqual(
    parse({ type: "message.updated", spaceId: "s1", conversationId: "c1", message: ended })?.message,
    ended,
  );
  // A pod of an earlier release does not say with what a call began; what a later one may add shows as an ordinary call.
  for (const startedWith of [undefined, "camera"]) {
    const event = parse({
      type: "message.created",
      spaceId: "s1",
      conversationId: "c1",
      message: message({ kind: "call", call: { ...CALL, startedWith } }),
    });
    assert.equal(event?.message.call?.startedWith, "voice");
  }
  // A call that cannot be read leaves the entry without it; an unknown kind of message is shown as text.
  for (const broken of [{ ...CALL, id: "" }, { ...CALL, people: -1 }, { ...CALL, startedAt: 5 }, "call"]) {
    const event = parse({
      type: "message.created",
      spaceId: "s1",
      conversationId: "c1",
      message: message({ kind: "call", call: broken }),
    });
    assert.equal(event?.message.call, null);
  }
  const future = parse({
    type: "message.created",
    spaceId: "s1",
    conversationId: "c1",
    message: message({ kind: "poll" }),
  });
  assert.equal(future?.message.kind, "text");
});

test("call.changed names Space, conversation and call, nothing of who is in it", () => {
  const event = { type: "call.changed", spaceId: "s1", conversationId: "c1", callId: "k1" };
  assert.deepEqual(parse({ ...event, present: ["m1"] }), event);
  for (const field of ["spaceId", "conversationId", "callId"]) {
    assert.equal(parse({ ...event, [field]: undefined }), null);
    assert.equal(parse({ ...event, [field]: "" }), null);
  }
});

test("a reply that was also sent to the conversation keeps its place there and what it answers", () => {
  const root = {
    id: "n0",
    kind: "text",
    body: "Wer kommt? <@m1>",
    mentions: [{ id: "m1", kind: "person", name: "Ada", avatarUrl: null, status: "active", guest: false }],
    groupMentions: [{ id: "g1", handle: "design" }],
    customEmoji: [{ id: "e1", name: "nacho", imageUrl: "/emoji/e1", animationUrl: null }],
    attachmentCount: 2,
    deletedAt: null,
    revision: 4,
    lastReplySeq: 3,
  };
  const place = { seq: 12, threadSeq: 2, root };
  const read = (value) =>
    parse({
      type: "message.created",
      spaceId: "s1",
      conversationId: "c1",
      message: message({ seq: 2, threadRootId: "n0", conversationPlace: value }),
    })?.message.conversationPlace;
  assert.deepEqual(read({ ...place, extra: 1, root: { ...root, extra: 1 } }), place);
  // A server of the previous release does not send it; what cannot be read counts as not sent.
  assert.equal(read(undefined), null);
  assert.equal(read({ ...place, seq: 0 }), null);
  assert.equal(read({ ...place, root: { ...root, body: null } }), null);
  // A kind of a later release shows as text.
  assert.equal(read({ ...place, root: { ...root, kind: "call" } })?.root.kind, "call");
  assert.equal(read({ ...place, root: { ...root, kind: "poll" } })?.root.kind, "text");
  const shared = { ...root, kind: "call", callStartedWith: "screen" };
  assert.equal(read({ ...place, root: shared })?.root.callStartedWith, "screen");
});

test("what a message forwards arrives complete, and leaves open where the original stands", () => {
  const ada = { id: "m1", kind: "person", name: "Ada", avatarUrl: null, status: "active", guest: false };
  const file = {
    id: "f1",
    name: "plan.pdf",
    size: 3,
    mediaType: "application/pdf",
    status: "uploading",
    unscanned: false,
    url: null,
    image: null,
    thumbnail: null,
    media: null,
    createdAt: "2030-03-05T12:00:00Z",
  };
  const clip = {
    ...file,
    id: "f2",
    name: "demo.mp4",
    mediaType: "video/mp4",
    media: { kind: "video", durationMs: 4200, width: 1280, height: 720 },
  };
  const forwarded = {
    author: ada,
    authorName: "Ada",
    kind: "text",
    body: "Der Plan <@m1> <:e1>",
    mentions: [ada],
    groupMentions: [],
    customEmoji: [{ id: "e1", name: "nacho", imageUrl: "/emoji/e1", animationUrl: null }],
    attachments: [file, clip],
    withheld: [{ name: "neu.zip", reason: "scanning" }],
    createdAt: "2030-03-04T09:00:00Z",
    label: { name: "CI", emoji: "🚀" },
    via: "Assistant",
    place: "channel",
    originalDeleted: false,
  };
  const read = (value) =>
    parse({
      type: "message.created",
      spaceId: "s1",
      conversationId: "c1",
      message: message({ body: "", forwarded: value }),
    })?.message.forwarded;
  // The event says null for everybody; a response would mean by it that the person cannot read the original.
  assert.deepEqual(read({ ...forwarded, origin: null, extra: 1 }), forwarded);
  assert.equal("origin" in read({ ...forwarded, origin: null }), false);

  // Somebody of another Space has a name and no profile; a deleted original has lost its place.
  const foreign = { ...forwarded, author: null, place: "other_space" };
  assert.deepEqual(read({ ...foreign, origin: null }), foreign);
  const deleted = { ...forwarded, body: "", attachments: [], withheld: [], place: null, originalDeleted: true };
  assert.deepEqual(read({ ...deleted, origin: null }), deleted);

  // What a later release adds: a place counts as none, a reason as lost.
  assert.equal(read({ ...forwarded, place: "moon" }).place, null);
  assert.deepEqual(read({ ...forwarded, withheld: [{ name: "a", reason: "new" }, { name: 1 }, null] }).withheld, [
    { name: "a", reason: "lost" },
  ]);
  assert.equal(read(undefined), null);
  assert.equal(read({ ...forwarded, body: null }), null);
  assert.equal(read({ ...forwarded, createdAt: 1 }), null);
});

test("messages.expired names the place and the moment up to which everything is gone", () => {
  const event = {
    type: "messages.expired",
    spaceId: "s1",
    conversationId: "c1",
    seq: 12,
    saidUntil: "2030-03-01T12:00:00Z",
    pinCount: 1,
  };
  assert.deepEqual(parse({ ...event, body: "x" }), event);
  assert.deepEqual(parse({ ...event, seq: 0, pinCount: 0 }), { ...event, seq: 0, pinCount: 0 });
  for (const field of ["spaceId", "conversationId", "seq", "saidUntil", "pinCount"]) {
    assert.equal(parse({ ...event, [field]: undefined }), null, field);
  }
  assert.equal(parse({ ...event, saidUntil: "yesterday" }), null);
  assert.equal(parse({ ...event, seq: -1 }), null);
});

test("a message says that it deletes itself; a time this client does not know counts as the longest", () => {
  const shown = (selfDeleting) =>
    parse({
      type: "message.created",
      spaceId: "s1",
      conversationId: "c1",
      message: message({ body: "", selfDeleting }),
    })?.message.selfDeleting;
  const endsAt = "2030-03-12T12:00:00Z";
  assert.deepEqual(shown({ readableSeconds: 600, endsAt, body: "secret" }), { readableSeconds: 600, endsAt });
  assert.deepEqual(shown({ readableSeconds: 30, endsAt }), { readableSeconds: 86_400, endsAt });
  assert.equal(shown({ readableSeconds: 600 }), null);
  assert.equal(shown(undefined), null);
});

test("openings: which list has changed, and how many have opened a message, never who", () => {
  assert.deepEqual(parse({ type: "openings.changed", spaceId: "s1", messageId: "n1" }), {
    type: "openings.changed",
    spaceId: "s1",
  });
  const opened = {
    type: "message.opened",
    spaceId: "s1",
    conversationId: "c1",
    messageId: "n1",
    opened: 0,
    readers: 3,
  };
  assert.deepEqual(parse({ ...opened, memberId: "m1" }), opened);
  assert.equal(parse({ ...opened, readers: undefined }), null);
  assert.equal(parse({ ...opened, messageId: undefined }), null);
});
