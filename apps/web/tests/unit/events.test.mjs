import assert from "node:assert/strict";
import test from "node:test";
import { parseEvent } from "../../src/lib/realtime/events.ts";

function message(overrides = {}) {
  return {
    id: "n1",
    conversationId: "c1",
    seq: 7,
    clientId: "k1",
    author: { id: "m1", name: "Ada", avatarUrl: null, status: "active" },
    kind: "text",
    body: "Hallo",
    mentions: [],
    mentionsAll: false,
    reactions: [],
    threadRootId: null,
    thread: null,
    attachments: [],
    revision: 1,
    editedAt: null,
    deletedAt: null,
    createdAt: "2030-03-05T12:00:00Z",
    permalink: "https://app.example/s/space/c/c1/m/n1",
    ...overrides,
  };
}

function parse(event) {
  return parseEvent(JSON.stringify(event));
}

test("liest das hello-Event und lässt zusätzliche Felder fallen", () => {
  assert.deepEqual(parseEvent('{"type":"hello","build":"1.2.3","neu":true}'), { type: "hello", build: "1.2.3" });
});

test("unbekannte Typen werden ignoriert", () => {
  assert.equal(parseEvent('{"type":"typing.started","spaceId":"s1","conversationId":"c1"}'), null);
  assert.equal(parseEvent('{"spaceId":"s1"}'), null);
});

test("kaputte und binäre Frames werden ignoriert", () => {
  assert.equal(parseEvent("{"), null);
  assert.equal(parseEvent("null"), null);
  assert.equal(parseEvent("[]"), null);
  assert.equal(parseEvent(new ArrayBuffer(4)), null);
  assert.equal(parseEvent('{"type":"hello"}'), null);
});

test("resync und memberships.changed tragen nur ihren Typ", () => {
  assert.deepEqual(parse({ type: "resync", grund: "langsam" }), { type: "resync" });
  assert.deepEqual(parse({ type: "memberships.changed" }), { type: "memberships.changed" });
});

test("eine neue oder geänderte Nachricht kommt vollständig und ohne zusätzliche Felder an", () => {
  for (const type of ["message.created", "message.updated"]) {
    const event = parse({
      type,
      spaceId: "s1",
      conversationId: "c1",
      message: { ...message(), pinned: true, author: { id: "m1", name: "Ada", status: "active", avatar: "x" } },
      extra: 1,
    });
    assert.deepEqual(event, { type, spaceId: "s1", conversationId: "c1", message: message() });
  }
});

test("eine gelöschte Nachricht kommt mit leerem Text und Zeitpunkt an, ein gelöschter Account ohne Namen", () => {
  const deleted = message({
    body: "",
    deletedAt: "2030-03-05T12:05:00Z",
    author: { id: "m1", name: "", avatarUrl: null, status: "removed" },
  });
  const event = parse({ type: "message.updated", spaceId: "s1", conversationId: "c1", message: deleted });
  assert.deepEqual(event?.message, deleted);
});

test("was mit Threads, Reactions, Mentions und Dateien dazukam, darf fehlen: Ein älterer Server sendet es nicht", () => {
  const { kind, mentions, mentionsAll, reactions, threadRootId, thread, attachments, revision, ...old } = message();
  const event = parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: old });
  assert.deepEqual(event?.message, message());
});

test("ein Mitglied trägt die Adresse seines Bildes; nennt der Server keine, hat es keines", () => {
  const address = "/api/v1/spaces/s1/members/m1/avatar?v=b1";
  const shown = (author) =>
    parse({ type: "message.created", spaceId: "s1", conversationId: "c1", message: message({ author }) })?.message
      .author;
  assert.deepEqual(shown({ id: "m1", name: "Ada", avatarUrl: address, status: "active" }), {
    id: "m1",
    name: "Ada",
    avatarUrl: address,
    status: "active",
  });
  // Ein älterer Server kennt das Feld nicht; was keine Adresse ist, zählt wie keine.
  for (const avatarUrl of [undefined, null, 7, { url: address }]) {
    assert.equal(shown({ id: "m1", name: "Ada", avatarUrl, status: "active" })?.avatarUrl, null);
  }
});

test("eine Nachricht trägt ihre Art, wen sie erwähnt, ihre Reactions, ihren Thread und ihre Fassung", () => {
  const bo = { id: "m2", name: "Bo", avatarUrl: "/api/v1/spaces/s1/members/m2/avatar?v=b2", status: "active" };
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
  // Eine Antwort nennt ihre Ausgangsnachricht.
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
    createdAt: "2030-03-05T11:59:00Z",
    ...overrides,
  };
}

test("eine Nachricht trägt ihre Dateien mit Stand, Adresse und Vorschaubild", () => {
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

test("eine Datei, die sich nicht lesen lässt, fällt weg; ein halbes Vorschaubild auch, nicht die Datei", () => {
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

test("was an den neuen Feldern einer Nachricht nicht stimmt, fällt weg, nicht die Nachricht", () => {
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
      mentions: [{ id: "m2", name: "Bo", avatarUrl: null, status: "active" }],
      // Ob man selbst reagiert hat, sagt kein Event: Es geht an alle.
      reactions: [{ emoji: "👍", count: 2 }],
    }),
  );
});

test("message.updated nennt die Reaction, die es auslöste", () => {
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

test("threads.changed nennt Space, Konversation und Ausgangsnachricht", () => {
  const event = { type: "threads.changed", spaceId: "s1", conversationId: "c1", messageId: "n1" };
  assert.deepEqual(parse({ ...event, unread: 2 }), event);
  assert.equal(parse({ ...event, messageId: undefined }), null);
  assert.equal(parse({ ...event, conversationId: "" }), null);
  assert.equal(parse({ ...event, spaceId: 5 }), null);
});

test("einer Nachricht darf kein benötigtes Feld fehlen", () => {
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

test("eine Nachricht gehört in die Konversation, für die das Event sie meldet", () => {
  const event = { type: "message.created", spaceId: "s1", conversationId: "c2", message: message() };
  assert.equal(parse(event), null);
});

test("conversation.changed nennt Space und Konversation", () => {
  assert.deepEqual(parse({ type: "conversation.changed", spaceId: "s1", conversationId: "c1", name: "neu" }), {
    type: "conversation.changed",
    spaceId: "s1",
    conversationId: "c1",
  });
  assert.equal(parse({ type: "conversation.changed", spaceId: "s1" }), null);
  assert.equal(parse({ type: "conversation.changed", conversationId: "c1" }), null);
});

test("read.updated trägt den Lesestand, auch den vor der ersten Nachricht", () => {
  const event = { type: "read.updated", spaceId: "s1", conversationId: "c1", lastReadSeq: 0 };
  assert.deepEqual(parse({ ...event, unreadCount: 3 }), event);
  assert.deepEqual(parse({ ...event, lastReadSeq: 12 })?.lastReadSeq, 12);
  // Wie oft das Mitglied danach noch erwähnt ist, sendet ein neuerer Server mit.
  assert.deepEqual(parse({ ...event, mentionCount: 2 }), { ...event, mentionCount: 2 });
  assert.deepEqual(parse({ ...event, mentionCount: -1 }), event);
  assert.equal(parse({ ...event, lastReadSeq: -1 }), null);
  assert.equal(parse({ ...event, lastReadSeq: "3" }), null);
  assert.equal(parse({ type: "read.updated", spaceId: "s1", conversationId: "c1" }), null);
});

test("typing nennt, wer wo tippt; ohne Thread und ohne „aufgehört“ gilt das Eingabefeld der Konversation", () => {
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

test("presence nennt den Status von Mitgliedern eines Space; ein unbekannter Status entfällt", () => {
  const event = {
    type: "presence",
    spaceId: "s1",
    members: [
      { memberId: "m1", status: "online", seit: "eben" },
      { memberId: "m2", status: "away" },
      { memberId: "m3", status: "offline" },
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
      { memberId: "m2", status: "away" },
      { memberId: "m3", status: "offline" },
    ],
  });
  assert.deepEqual(parse({ ...event, members: [] }), { type: "presence", spaceId: "s1", members: [] });
  assert.equal(parse({ ...event, members: "alle" }), null);
  assert.equal(parse({ ...event, spaceId: undefined }), null);
});

test("notification.created nennt die Nachricht und den Grund; ein unbekannter Grund gilt als der allgemeinste", () => {
  const event = { type: "notification.created", spaceId: "s1", conversationId: "c1", messageId: "n1", kind: "mention" };
  assert.deepEqual(parse({ ...event, body: "geheim" }), event);
  for (const kind of ["mention", "thread", "direct", "message"]) {
    assert.equal(parse({ ...event, kind }).kind, kind);
  }
  // Ein neuerer Server kennt Gründe, die dieser Tab nicht kennt: Gemeldet wird trotzdem.
  assert.equal(parse({ ...event, kind: "reminder" }).kind, "message");
  assert.equal(parse({ ...event, kind: undefined }).kind, "message");
  for (const field of ["spaceId", "conversationId", "messageId"]) {
    assert.equal(parse({ ...event, [field]: undefined }), null);
    assert.equal(parse({ ...event, [field]: "" }), null);
    assert.equal(parse({ ...event, [field]: 7 }), null);
  }
});

test("file.blocked nennt die Datei und, wo es eine gibt, die Konversation", () => {
  const event = { type: "file.blocked", spaceId: "s1", fileId: "f1", name: "eicar.com" };
  assert.deepEqual(parse({ ...event, conversationId: "c1", signature: "Eicar" }), { ...event, conversationId: "c1" });
  // Eine Datei, die noch an keiner Nachricht hängt, gehört zu keiner Konversation.
  assert.deepEqual(parse(event), event);
  assert.deepEqual(parse({ ...event, conversationId: "" }), event);
  // Ein leerer Name ist ein Name: Die Person soll trotzdem erfahren, dass ihre Datei blockiert ist.
  assert.equal(parse({ ...event, name: "" }).name, "");
  for (const field of ["spaceId", "fileId"]) {
    assert.equal(parse({ ...event, [field]: undefined }), null);
    assert.equal(parse({ ...event, [field]: "" }), null);
  }
  assert.equal(parse({ ...event, name: undefined }), null);
  assert.equal(parse({ ...event, name: 7 }), null);
});

test("Events eines Space nennen ihn", () => {
  for (const type of ["conversations.changed", "space.changed", "members.changed"]) {
    assert.deepEqual(parse({ type, spaceId: "s1", mehr: true }), { type, spaceId: "s1" });
    assert.equal(parse({ type }), null);
    assert.equal(parse({ type, spaceId: "" }), null);
    assert.equal(parse({ type, spaceId: 5 }), null);
  }
});
