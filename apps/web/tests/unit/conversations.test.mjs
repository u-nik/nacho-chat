import assert from "node:assert/strict";
import test from "node:test";
import {
  conversationName,
  conversationSections,
  countMessage,
  directPeer,
  inactiveParticipants,
  isChannel,
  isMuted,
  levelled,
  mentionTotal,
  mergeConversation,
  mutedTotal,
  neighbourConversation,
  reportedCount,
  reportedUnread,
  spaceMentions,
  spaceMuted,
  spaceThreads,
  spaceUnread,
  startConversation,
  unreadBadge,
  unreadTotal,
  waitingIn,
  withConversation,
  withMessageSeq,
  withNotificationLevel,
  withoutConversation,
  withReadState,
  withSpaceUnread,
} from "../../src/lib/conversations.ts";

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
  return conversationName(conversation, ADA.id, "de", "Gelöschter Nutzer");
}

test("Channels sind die öffentlichen und privaten Konversationen", () => {
  assert.deepEqual(
    ["public", "private", "dm", "group_dm"].map((kind) => isChannel({ kind })),
    [true, true, false, false],
  );
});

test("ein Channel heißt, wie er heißt; eine Direktnachricht nach den anderen", () => {
  assert.equal(nameOf(channel("c1", "allgemein")), "allgemein");
  assert.equal(nameOf(direct("d1", [ADA, BEN])), "Ben");
  assert.equal(nameOf(direct("d2", [ADA, BEN, CY])), "Ben und Cy");
  assert.equal(nameOf(direct("d3", [BEN, ADA, CY, GONE])), "Ben, Cy und Gelöschter Nutzer");
  assert.equal(
    conversationName(direct("d3", [ADA, BEN, CY, GONE]), ADA.id, "en", "Deleted user"),
    "Ben, Cy, and Deleted user",
  );
  // Wer allein übrig ist, sieht sich selbst statt einer leeren Zeile.
  assert.equal(nameOf(direct("d4", [ADA])), "Ada");
});

test("wer von den anderen nicht mehr aktiv ist, wird genannt", () => {
  assert.deepEqual(inactiveParticipants(direct("d1", [ADA, BEN, CY, GONE]), ADA.id), [CY, GONE]);
  assert.deepEqual(inactiveParticipants(direct("d1", [ADA, BEN]), ADA.id), []);
});

test("den Status zeigt eine Direktnachricht zu zweit vom aktiven Gegenüber, sonst von niemandem", () => {
  assert.equal(directPeer(direct("d1", [ADA, BEN]), ADA.id), BEN);
  // Im Gespräch mit sich selbst ist man es selbst.
  assert.equal(directPeer(direct("d2", [ADA]), ADA.id), ADA);
  assert.equal(directPeer(direct("d3", [ADA, CY]), ADA.id), undefined, "wer deaktiviert ist, hat keinen Status");
  assert.equal(directPeer(direct("d4", [ADA, BEN, CY]), ADA.id), undefined, "eine Gruppe hat nicht einen Status");
  assert.equal(directPeer(channel("c1", "allgemein"), ADA.id), undefined);
});

test("ein Tastenkürzel wechselt zur nächsten oder vorigen Konversation und beginnt am Ende wieder von vorn", () => {
  const unread = { membership: { lastReadSeq: 0, unreadCount: 2 } };
  const ordered = [channel("c1", "a"), channel("c2", "b", unread), channel("c3", "c"), channel("c4", "d", unread)];
  const to = (currentId, step, unreadOnly = false) =>
    neighbourConversation(ordered, currentId, step, unreadOnly)?.id ?? null;
  assert.equal(to("c1", 1), "c2");
  assert.equal(to("c4", 1), "c1", "nach der letzten kommt die erste");
  assert.equal(to("c1", -1), "c4");
  assert.equal(to(null, 1), "c1", "ohne gezeigte Konversation beginnt es vorn");
  assert.equal(to(null, -1), "c4");
  assert.equal(to("c2", 1, true), "c4", "Gelesenes wird übersprungen");
  assert.equal(to("c4", 1, true), "c2");
  assert.equal(to("c1", -1, true), "c4");
  // Eine stumme Konversation ist nur ein Ziel, wenn die Person dort erwähnt ist: Ihr Ungelesenes meldet sie nicht.
  const muted = (id, mentionCount) =>
    channel(id, id, { membership: { lastReadSeq: 0, unreadCount: 4, mentionCount, notificationLevel: "muted" } });
  const quiet = [ordered[0], muted("c5", 0), muted("c6", 1), ordered[1]];
  assert.equal(neighbourConversation(quiet, "c1", 1, true)?.id, "c6", "die stumme ohne Erwähnung wird übersprungen");
  assert.equal(neighbourConversation(quiet, "c2", -1, true)?.id, "c6");
  assert.equal(neighbourConversation(quiet, "c1", 1, false)?.id, "c5", "ohne die Einschränkung zählt jede");
  // Die gezeigte ist die einzige mit Ungelesenem oder die einzige überhaupt: kein Ziel.
  assert.equal(neighbourConversation([ordered[0], ordered[1]], "c2", 1, true), null);
  assert.equal(neighbourConversation([ordered[0]], "c1", 1, false), null);
  assert.equal(neighbourConversation([], null, 1, false), null);
});

test("die Seitenleiste trennt Channels und Direktnachrichten und ordnet sie nach Namen", () => {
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
  // Ziffern zählen als Zahl, Groß- und Kleinschreibung nicht, Umlaute stehen bei ihrem Grundbuchstaben.
  assert.deepEqual(
    sections.channels.map((entry) => entry.name),
    ["ärger", "kanal-2", "kanal-10", "Zentrale"],
  );
  assert.deepEqual(
    sections.directs.map((entry) => entry.id),
    ["d2", "d1"],
  );
});

test("gleiche Namen behalten eine feste Reihenfolge", () => {
  const items = [direct("d2", [ADA, BEN]), direct("d1", [ADA, { ...BEN, id: "m-ben-2" }])];
  assert.deepEqual(
    conversationSections(items, nameOf, "de").directs.map((entry) => entry.id),
    ["d1", "d2"],
  );
});

test("ein Space öffnet in der zuletzt geöffneten Konversation, sonst im Haupt-Channel", () => {
  const items = [channel("c1", "allgemein", { isMain: true }), channel("c2", "technik")];
  assert.equal(startConversation(items, "c2")?.id, "c2");
  assert.equal(startConversation(items, null)?.id, "c1");
  // Die gemerkte gibt es in der eigenen Liste nicht mehr.
  assert.equal(startConversation(items, "weg")?.id, "c1");
  assert.equal(startConversation([channel("c2", "technik")], null), null);
  assert.equal(startConversation([], "c2"), null);
});

test("der Zähler eines Space ist die Summe seiner Konversationen und endet bei 99+", () => {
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

function state(data, id = "c1") {
  const entry = data.items.find((conversation) => conversation.id === id);
  return [entry.lastSeq, entry.membership.lastReadSeq, entry.membership.unreadCount];
}

test("die Nachricht eines anderen zählt als ungelesen, die eigene setzt den Lesestand", () => {
  const before = list(channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 2, unreadCount: 2 } }));
  assert.deepEqual(state(withMessageSeq(before, "c1", 5, false)), [5, 2, 3]);
  assert.deepEqual(state(withMessageSeq(before, "c1", 5, true)), [5, 5, 0]);
  assert.deepEqual(state(before), [4, 2, 2], "der alte Stand bleibt unberührt");
});

test("dieselbe Nachricht aus Antwort und Event zählt einmal, eine ältere gar nicht", () => {
  const before = list(channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 4, unreadCount: 0 } }));
  const once = withMessageSeq(before, "c1", 5, false);
  assert.deepEqual(state(withMessageSeq(once, "c1", 5, false)), [5, 4, 1]);
  assert.deepEqual(state(withMessageSeq(once, "c1", 3, false)), [5, 4, 1]);
  // Die eigene Nachricht, deren Event verspätet kommt, setzt den Lesestand nicht zurück.
  assert.deepEqual(state(withMessageSeq(withReadState(once, "c1", 5), "c1", 4, true)), [5, 5, 0]);
});

test("eine neue Nachricht zählt in der Liste, die jemand zeigt; sonst zählt der Zähler des Space selbst", () => {
  const shown = list(channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 4, unreadCount: 0 } }));
  const counted = countMessage(shown, "c1", 5, false);
  assert.equal(counted.kind, "listed");
  assert.deepEqual(state(counted.list), [5, 4, 1]);
  assert.deepEqual(state(countMessage(shown, "c1", 5, true).list), [5, 5, 0]);
  // Dieselbe Nachricht ein zweites Mal ändert nichts.
  assert.deepEqual(state(countMessage(counted.list, "c1", 5, false).list), [5, 4, 1]);
  // Keine Liste, die zählt (der Space ist nicht offen): Die Nachricht eines anderen zählt eins, die eigene nichts.
  assert.deepEqual(countMessage(undefined, "c1", 5, false), { kind: "unlisted", unread: 1, mentions: 0 });
  assert.deepEqual(countMessage(undefined, "c1", 5, true), { kind: "unlisted", unread: 0, mentions: 0 });
  // Erwähnt sie die Person, zählt auch das; die eigene Nachricht erwähnt niemanden für sich selbst.
  assert.deepEqual(countMessage(undefined, "c1", 5, false, true), { kind: "unlisted", unread: 1, mentions: 1 });
  assert.deepEqual(countMessage(undefined, "c1", 5, true, true), { kind: "unlisted", unread: 0, mentions: 0 });
});

function mentions(data, id = "c1") {
  return data.items.find((conversation) => conversation.id === id).membership.mentionCount;
}

test("eine Erwähnung zählt einmal, wenn die Nachricht neu ist, und nie für die eigene", () => {
  const before = list(
    channel("c1", "a", { lastSeq: 4, membership: { lastReadSeq: 4, unreadCount: 0, mentionCount: 0 } }),
  );
  const once = withMessageSeq(before, "c1", 5, false, true);
  assert.equal(mentions(once), 1);
  assert.equal(mentions(withMessageSeq(once, "c1", 5, false, true)), 1, "Antwort und Event derselben Nachricht");
  assert.equal(mentions(withMessageSeq(once, "c1", 6, false, false)), 1);
  assert.equal(mentions(withMessageSeq(once, "c1", 6, false, true)), 2);
  assert.equal(mentions(withMessageSeq(before, "c1", 5, true, true)), 0);
  assert.equal(mentions(countMessage(before, "c1", 5, false, true).list), 1);
  assert.equal(mentionTotal(once.items), 1);
  assert.equal(mentionTotal([channel("c9", "x", { membership: null })]), 0);
});

test("wer alles gelesen hat, ist nirgends mehr erwähnt; sonst gilt, was der Server zum Lesestand nennt", () => {
  const before = list(
    channel("c1", "a", { lastSeq: 9, membership: { lastReadSeq: 4, unreadCount: 5, mentionCount: 3 } }),
  );
  assert.equal(mentions(withReadState(before, "c1", 9)), 0);
  assert.equal(mentions(withReadState(before, "c1", 9, 2)), 0, "ohne Ungelesenes ist keine Erwähnung offen");
  assert.equal(mentions(withReadState(before, "c1", 6, 1)), 1);
  assert.equal(mentions(withReadState(before, "c1", 6)), 3, "ein Server vor M3 nennt die Zahl nicht");
  // Wer sendet, hat bis dahin gelesen.
  assert.equal(mentions(withMessageSeq(before, "c1", 10, true)), 0);
});

test("fehlt der gezeigten Liste die Konversation einer Nachricht, ist die Liste veraltet", () => {
  // Nachrichten hören nur Mitglieder: Die Konversation gehört in die Liste, also lädt sie neu, statt die Nachricht zu verschlucken.
  const shown = list(channel("c1", "a"));
  assert.deepEqual(countMessage(shown, "neu", 1, false), { kind: "missing" });
  assert.deepEqual(countMessage(shown, "neu", 1, true), { kind: "missing" });
  assert.deepEqual(countMessage(list(), "neu", 1, false), { kind: "missing" });
});

test("eine Konversation, die nicht in der Liste steht, ändert sie nicht", () => {
  const before = list(channel("c1", "a"));
  assert.equal(withMessageSeq(before, "fremd", 1, false), before);
  assert.equal(withReadState(before, "fremd", 1), before);
  assert.equal(withoutConversation(before, "fremd"), before);
  assert.equal(withMessageSeq(undefined, "c1", 1, false), undefined);
  assert.equal(withReadState(undefined, "c1", 1), undefined);
});

test("der Lesestand geht vor und zurück, der Zähler folgt aus beiden Sequenznummern", () => {
  const before = list(channel("c1", "a", { lastSeq: 9, membership: { lastReadSeq: 4, unreadCount: 5 } }));
  assert.deepEqual(state(withReadState(before, "c1", 9)), [9, 9, 0]);
  assert.deepEqual(state(withReadState(before, "c1", 2)), [9, 2, 7]);
  // Ein Stand hinter dem Ende, das die Liste kennt, ergibt nie einen negativen Zähler.
  assert.deepEqual(state(withReadState(before, "c1", 12)), [9, 12, 0]);
});

test("der neu geladene Stand behält, was die Liste aus Events schon weiß", () => {
  const known = channel("c1", "alt", { lastSeq: 8, membership: { lastReadSeq: 8, unreadCount: 0 } });
  // Geladen, bevor die eigene Nachricht 8 gespeichert war.
  const loaded = channel("c1", "neu", { lastSeq: 7, membership: { lastReadSeq: 5, unreadCount: 2 } });
  const merged = mergeConversation(known, loaded);
  assert.equal(merged.name, "neu");
  assert.deepEqual([merged.lastSeq, merged.membership.lastReadSeq, merged.membership.unreadCount], [8, 8, 0]);

  // Der Server ist weiter als die Liste: Sein Stand gilt.
  const fresh = channel("c1", "neu", { lastSeq: 12, membership: { lastReadSeq: 10, unreadCount: 2 } });
  const adopted = mergeConversation(known, fresh);
  assert.deepEqual([adopted.lastSeq, adopted.membership.lastReadSeq, adopted.membership.unreadCount], [12, 10, 2]);
  assert.equal(mergeConversation(undefined, fresh), fresh);
});

test("eine Konversation kommt in die Liste, ersetzt ihren Eintrag oder verschwindet", () => {
  const before = list(channel("c1", "a"));
  assert.deepEqual(
    withConversation(before, channel("c2", "b")).items.map((entry) => entry.id),
    ["c1", "c2"],
  );
  assert.equal(withConversation(before, channel("c1", "umbenannt")).items[0].name, "umbenannt");
  // Wer ihr nicht mehr angehört, führt sie nicht mehr in der eigenen Liste.
  assert.deepEqual(withConversation(before, channel("c1", "a", { membership: null })).items, []);
  assert.deepEqual(withoutConversation(before, "c1").items, []);
  assert.equal(withConversation(undefined, channel("c1", "a")), undefined);
});

test("der Zähler eines Space lässt sich lesen und setzen; ein unbekannter Space kommt dazu", () => {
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
  assert.equal(withSpaceUnread(counts, "s1", 3), counts, "ohne Änderung bleibt es dasselbe Objekt");
  assert.equal(withSpaceUnread(undefined, "s1", 3), undefined);
});

test("neben dem Ungelesenen zählt ein Space Erwähnungen und ungelesene Threads", () => {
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

test("eine stumme Konversation zählt nicht zum Ungelesenen des Space, ihre Erwähnungen schon", () => {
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
  // Ein Server vor M4 nennt keine Stufe, und wer nur zusieht, hat keine.
  assert.equal(isMuted(loud), false);
  assert.equal(isMuted(channel("c4", "d", { membership: null })), false);
  assert.equal(unreadTotal([loud, muted, quiet]), 5);
  // Was eine Konversation meldet, gilt in der Seitenleiste, im Schnellwechsler und für die Kürzel gleich.
  assert.deepEqual([loud, muted, quiet].map(reportedUnread), [3, 0, 2]);
  assert.deepEqual([loud, muted, quiet].map(reportedCount), [3, 2, 2], "eine stumme meldet nur ihre Erwähnungen");
  assert.equal(reportedCount(channel("c4", "d", { membership: null })), 0);
  assert.equal(mentionTotal([loud, muted, quiet]), 3);
  assert.equal(mutedTotal([loud, muted, quiet]), 1);
  // Ihr eigener Zähler bleibt: Wer sie öffnet, sieht, wie viel dort wartet.
  assert.deepEqual(state(withMessageSeq(list(muted), "c2", 6, false), "c2"), [6, 0, 6]);
});

test("die gewählte Stufe steht an der Mitgliedschaft und lässt alles andere stehen", () => {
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
  // Dieselbe Stufe noch einmal und eine Konversation, der die Person nicht angehört, bleiben dasselbe Objekt.
  assert.equal(levelled(before.items[0], "mentions"), before.items[0]);
  const watched = channel("c3", "c", { membership: null });
  assert.equal(levelled(watched, "muted"), watched);
});

test("ohne Liste weiß der Browser in einem Space mit stummen Konversationen nicht, ob eine Nachricht zählt", () => {
  assert.deepEqual(countMessage(undefined, "c1", 5, false, false, 0), { kind: "unlisted", unread: 1, mentions: 0 });
  assert.deepEqual(countMessage(undefined, "c1", 5, false, true, 0), { kind: "unlisted", unread: 1, mentions: 1 });
  assert.deepEqual(countMessage(undefined, "c1", 5, false, false, 1), { kind: "uncertain" });
  assert.deepEqual(countMessage(undefined, "c1", 5, false, true, 2), { kind: "uncertain" });
  // Die eigene Nachricht zählt nie; daran ändert eine stumme Konversation nichts.
  assert.deepEqual(countMessage(undefined, "c1", 5, true, false, 1), { kind: "unlisted", unread: 0, mentions: 0 });
  // Mit der Liste rechnet der Browser selbst: Sie kennt die Stufe jeder Konversation.
  const shown = list(
    channel("c1", "a", { membership: { lastReadSeq: 0, unreadCount: 0, notificationLevel: "muted" } }),
  );
  const counted = countMessage(shown, "c1", 1, false, false, 1);
  assert.equal(counted.kind, "listed");
  assert.equal(unreadTotal(counted.list.items), 0);
});

test("ein Space nennt, wie viele Konversationen stumm sind; ein älterer Server nennt es nicht", () => {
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
  // Ohne Angabe bleibt die Zahl; mit ihr folgt sie der Liste.
  assert.equal(withSpaceUnread(counts, "s1", 4).spaces[0].mutedCount, 2);
  assert.equal(withSpaceUnread(counts, "s1", 3, 1, 3).spaces[0].mutedCount, 3);
  assert.equal(withSpaceUnread(counts, "s1", 3, 1, 2), counts);
});

test("das Label eines Space nennt, woraus sein Zähler besteht: Ein Thread ist keine ungelesene Nachricht", () => {
  assert.deepEqual(waitingIn(0, 0, 0), []);
  assert.deepEqual(waitingIn(0, 2, 0), [{ kind: "threads", count: 2 }]);
  assert.deepEqual(waitingIn(3, 0, 0), [{ kind: "unread", count: 3 }]);
  assert.deepEqual(waitingIn(3, 2, 1), [
    { kind: "unread", count: 3 },
    { kind: "threads", count: 2 },
    { kind: "mentions", count: 1 },
  ]);
});
