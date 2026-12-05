import assert from "node:assert/strict";
import test from "node:test";
import { HISTORY_PAGE_SIZE } from "../../src/constants/chat.ts";
import {
  aroundParam,
  arrivedSince,
  authorName,
  coversSeq,
  findMessage,
  historyBounds,
  historyMessages,
  historyRows,
  newerMessage,
  newerParam,
  olderParam,
  openingRow,
  openingSeq,
  placeMessage,
  prependOf,
  startParam,
  summarize,
} from "../../src/lib/messages.ts";

const ADA = { id: "m-ada", name: "Ada", status: "active" };
const BEN = { id: "m-ben", name: "Ben", status: "active" };
// Mittag in UTC ist in jeder Zeitzone, in der die Tests laufen, derselbe Kalendertag.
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

// Ein Ausschnitt aus Seiten; eine Zahl steht für die Nachricht mit dieser Sequenznummer.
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

test("die Nachrichten des Ausschnitts stehen streng nach seq, jede einmal", () => {
  const messages = historyMessages(history([3, 4], [4, 5], [1, 2]));
  assert.deepEqual(
    messages.map((entry) => entry.seq),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(historyMessages(undefined), []);
});

test("die Grenzen des Ausschnitts reichen über alle Seiten; ohne Nachrichten gibt es keine", () => {
  assert.deepEqual(historyBounds(history([3, 4], [5]).pages), { first: 3, last: 5 });
  assert.equal(historyBounds(history([]).pages), null);
});

test("der Ausschnitt um eine Nachricht hat sie in der Mitte, nahe dem Ende ist es das Ende", () => {
  const half = Math.floor(HISTORY_PAGE_SIZE / 2);
  assert.deepEqual(aroundParam(100, 500), { before: 100 + half + 1 });
  // Die jüngsten Nachrichten kommen ohne Angabe; so hängt der Ausschnitt gleich am Ende.
  assert.deepEqual(aroundParam(500 - half, 500), {});
  assert.deepEqual(aroundParam(500, 500), {});
});

test("der Verlauf beginnt an der verlinkten Nachricht, sonst an der ersten ungelesenen, sonst am Ende", () => {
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

test("nach oben lädt der Ausschnitt bis zur ersten Nachricht, nach unten fragt er hinter seinem Ende", () => {
  assert.deepEqual(olderParam(history([51, 52], [53]).pages), { before: 51 });
  assert.equal(olderParam(history([1, 2]).pages), undefined);
  assert.equal(olderParam(history([]).pages), undefined);
  assert.deepEqual(newerParam(history([51, 52], [53]).pages), { after: 53 });
  assert.deepEqual(newerParam(history([]).pages), { after: 0 });
});

test("der Ausschnitt enthält eine Stelle, wenn sie zwischen seinen Grenzen liegt", () => {
  const data = history([10, 11], [12]);
  assert.equal(coversSeq(data, 10), true);
  assert.equal(coversSeq(data, 12), true);
  assert.equal(coversSeq(data, 9), false);
  assert.equal(coversSeq(data, 13), false);
  assert.equal(coversSeq(undefined, 0), false);
  // Ein leerer Verlauf ist vollständig, solange die Konversation leer ist.
  assert.equal(coversSeq(history([]), 0), true);
  assert.equal(coversSeq(history([]), 1), false);
});

test("eine Nachricht findet sich über ihre Kennung, der Name über die letzte Nachricht des Mitglieds", () => {
  const data = history([1, message(2, { author: { ...BEN, name: "Ben alt" } })], [message(3, { author: BEN }), 4]);
  assert.equal(findMessage(data, "id-3")?.seq, 3);
  assert.equal(findMessage(data, "fremd"), null);
  assert.equal(findMessage(undefined, "id-3"), null);
  assert.equal(authorName(historyMessages(data), BEN.id), "Ben");
  assert.equal(authorName(historyMessages(data), "m-cy"), null);
});

test("eine Nachricht, die an das Ende anschließt, hängt an der letzten Seite", () => {
  const before = history([1, 2], [3]);
  const { history: after, reload } = placeMessage(before, message(4), 3);
  assert.equal(reload, false);
  assert.deepEqual(seqs(after), [
    [1, 2],
    [3, 4],
  ]);
  assert.deepEqual(seqs(before), [[1, 2], [3]], "der alte Stand bleibt unberührt");
});

test("Antwort und Event derselben Nachricht ergeben kein Doppel", () => {
  const sent = message(4);
  const once = placeMessage(history([1, 2, 3]), sent, 3).history;
  const twice = placeMessage(once, { ...sent }, 4);
  assert.equal(twice.reload, false);
  assert.deepEqual(seqs(twice.history), [[1, 2, 3, 4]]);
});

test("eine Bearbeitung ersetzt die Nachricht an ihrer Stelle; die spätere gilt, gelöscht bleibt gelöscht", () => {
  const before = history([1, 2], [3]);
  const edited = message(2, { body: "neu", editedAt: at(5) });
  const after = placeMessage(before, edited, 3);
  assert.equal(after.reload, false);
  assert.equal(after.history.pages[0].items[1].body, "neu");
  assert.deepEqual(seqs(after.history), [[1, 2], [3]]);

  // Die Antwort auf die frühere Bearbeitung trifft nach dem Event der späteren ein.
  const earlier = message(2, { body: "dazwischen", editedAt: at(4) });
  assert.equal(placeMessage(after.history, earlier, 3).history.pages[0].items[1].body, "neu");
  const later = message(2, { body: "noch neuer", editedAt: at(6) });
  assert.equal(placeMessage(after.history, later, 3).history.pages[0].items[1].body, "noch neuer");

  const deleted = message(2, { body: "", deletedAt: at(7) });
  const gone = placeMessage(after.history, deleted, 3).history;
  assert.equal(gone.pages[0].items[1].deletedAt, at(7));
  assert.equal(placeMessage(gone, later, 3).history.pages[0].items[1].deletedAt, at(7));
});

test("von zwei Fassungen einer Nachricht gilt die höhere, in welcher Reihenfolge sie auch eintreffen", () => {
  const second = message(2, { body: "zweite", revision: 2, editedAt: at(5) });
  const third = message(2, { body: "dritte", revision: 3, editedAt: at(4) });
  assert.equal(newerMessage(second, third), third);
  assert.equal(newerMessage(third, second), third, "die spätere Uhrzeit der älteren Fassung zählt nicht");
  // Eine Reaction oder eine neue Antwort ändert weder Text noch Zeitpunkt: Nur die Fassung sagt, was neuer ist.
  const reacted = message(2, { revision: 4, reactions: [{ emoji: "👍", count: 1, reacted: true }] });
  assert.equal(newerMessage(third, reacted), reacted);
  assert.equal(newerMessage(reacted, third), reacted);
  const deleted = message(2, { body: "", revision: 5, deletedAt: at(9) });
  assert.equal(newerMessage(deleted, reacted), deleted);
});

test("ob man selbst reagiert hat, bleibt stehen, wenn ein Event es offen lässt", () => {
  const known = message(2, {
    revision: 2,
    reactions: [
      { emoji: "👍", count: 2, reacted: true },
      { emoji: "🎉", count: 1, reacted: false },
    ],
  });
  // Das Event geht an alle und nennt nur die Zähler.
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
  // Die Antwort des Servers sagt es selbst und gilt, wie sie ist.
  const answered = message(2, { revision: 3, reactions: [{ emoji: "👍", count: 3, reacted: false }] });
  assert.equal(newerMessage(known, answered), answered);
  // Dieselbe Fassung noch einmal als Event nimmt der Antwort nichts.
  const again = message(2, { revision: 3, reactions: [{ emoji: "👍", count: 3 }] });
  assert.deepEqual(newerMessage(answered, again).reactions, [{ emoji: "👍", count: 3, reacted: false }]);
});

test("eine Lücke hinter dem Ende lässt den Verlauf neu laden, statt die Nachricht anzuhängen", () => {
  const before = history([1, 2, 3]);
  const placed = placeMessage(before, message(5), 3);
  assert.equal(placed.reload, true);
  assert.equal(placed.history, before);
  // Ohne Wissen über die Konversation gilt dasselbe.
  assert.equal(placeMessage(before, message(5), null).reload, true);
});

test("endete der Ausschnitt schon vorher nicht am Ende, lädt das Blättern nach und nichts neu", () => {
  const before = history([1, 2, 3]);
  const placed = placeMessage(before, message(9), 8);
  assert.equal(placed.reload, false);
  assert.equal(placed.history, before);
});

test("was vor dem Ausschnitt liegt, ändert ihn nicht; Unbekanntes mittendrin lädt ihn neu", () => {
  const before = history([10, 11, 12]);
  const older = placeMessage(before, message(4, { body: "bearbeitet", editedAt: at(1) }), 12);
  assert.equal(older.reload, false);
  assert.equal(older.history, before);
  const stranger = placeMessage(before, message(11, { id: "andere" }), 12);
  assert.equal(stranger.reload, true);
  assert.equal(stranger.history, before);
});

test("ein leerer Verlauf nimmt nur die erste Nachricht an, ein nicht geladener gar keine", () => {
  const first = placeMessage(history([]), message(1), 0);
  assert.equal(first.reload, false);
  assert.deepEqual(seqs(first.history), [[1]]);
  assert.equal(placeMessage(history([]), message(2), 0).reload, true);
  assert.deepEqual(placeMessage(undefined, message(1), 0), { history: undefined, reload: false });
});

function flags(rows) {
  return rows.map((row) => `${row.startsDay ? "T" : "-"}${row.grouped ? "G" : "-"}${row.startsUnread ? "N" : "-"}`);
}

const OPTIONS = { unreadAfterSeq: null, ownMemberId: BEN.id };

test("über der ersten Nachricht jedes Tages steht das Datum", () => {
  const rows = historyRows(
    [message(1), message(2, { createdAt: at(1) }), message(3, { createdAt: at(24 * 60) })],
    [],
    OPTIONS,
  );
  assert.deepEqual(flags(rows), ["T--", "-G-", "T--"]);
});

test("aufeinanderfolgende Nachrichten derselben Person stehen unter einem Kopf, solange sie dicht folgen", () => {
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
  // Die dritte folgt fünf Minuten nach der zweiten: Das ist nicht mehr dicht.
  assert.deepEqual(flags(rows), ["T--", "-G-", "---", "---", "-G-"]);
});

test("eine gelöschte Nachricht unterbricht die Gruppe", () => {
  const rows = historyRows(
    [message(1), message(2, { createdAt: at(1), body: "", deletedAt: at(2) }), message(3, { createdAt: at(2) })],
    [],
    OPTIONS,
  );
  assert.deepEqual(flags(rows), ["T--", "---", "---"]);
});

test("der Trenner „Neu“ steht vor der ersten ungelesenen Nachricht und beginnt einen eigenen Kopf", () => {
  const messages = [message(1), message(2, { createdAt: at(1) }), message(3, { createdAt: at(2) })];
  assert.deepEqual(flags(historyRows(messages, [], { ...OPTIONS, unreadAfterSeq: 1 })), ["T--", "--N", "-G-"]);
  // Alles gelesen: Die nächste Nachricht wäre die erste ungelesene, aber sie ist nicht da.
  assert.deepEqual(flags(historyRows(messages, [], { ...OPTIONS, unreadAfterSeq: 3 })), ["T--", "-G-", "-G-"]);
  assert.deepEqual(flags(historyRows(messages, [], { ...OPTIONS, unreadAfterSeq: 0 })), ["T-N", "-G-", "-G-"]);
});

test("das noch nicht Gesendete steht am Ende; die eigene Zeile bleibt dieselbe, wenn sie bestätigt ist", () => {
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
  assert.equal(rows[2].grouped, true, "sie folgt dicht auf die eigene Nachricht davor");

  const confirmed = message(3, { author: BEN, clientId: "neu", createdAt: at(2) });
  assert.equal(historyRows([message(1), own, confirmed], [], OPTIONS)[2].key, "own:neu");
});

test("ausstehende Nachrichten eines neuen Tages bekommen ihr Datum", () => {
  const outgoing = { clientId: "neu", body: "morgen", createdAt: at(24 * 60), status: "sending", error: null };
  assert.deepEqual(flags(historyRows([message(1)], [outgoing], OPTIONS)), ["T--", "T--"]);
});

test("der Verlauf öffnet an der verlinkten Nachricht, sonst am Trenner „Neu“, sonst am Ende", () => {
  const messages = [message(1), message(2), message(3)];
  const unread = historyRows(messages, [], { ...OPTIONS, unreadAfterSeq: 1 });
  assert.deepEqual(openingRow(unread, "id-3"), { index: 2, align: "center" });
  assert.deepEqual(openingRow(unread, null), { index: 1, align: "start" });
  // Die verlinkte Nachricht ist nicht geladen: wie ohne Link.
  assert.deepEqual(openingRow(unread, "fremd"), { index: 1, align: "start" });
  assert.equal(openingRow(historyRows(messages, [], OPTIONS), null), null);
});

test("wird oben nachgeladen, zählt, was vor die bisher erste Zeile trat und ob sie dabei ihre Höhe ändert", () => {
  const loaded = historyRows([message(3), message(4, { createdAt: at(1) })], [], OPTIONS);
  // Dieselbe Person am selben Tag: Die bisher erste Zeile verliert Datum und Kopf.
  const same = historyRows([message(1), message(2), message(3), message(4, { createdAt: at(1) })], [], OPTIONS);
  assert.deepEqual(prependOf(loaded[0], same), { count: 2, resized: "id-3" });
  // Eine andere Person am Tag davor: Sie bleibt, wie sie ist.
  const yesterday = { author: BEN, createdAt: at(-24 * 60) };
  const other = historyRows([message(1, yesterday), message(2, yesterday), ...loaded.map((row) => row.message)], [], {
    ...OPTIONS,
    ownMemberId: "m-niemand",
  });
  assert.deepEqual(prependOf(loaded[0], other), { count: 2, resized: null });
  // Nichts trat davor, oder die Zeile gibt es nicht mehr.
  assert.equal(prependOf(loaded[0], loaded), null);
  assert.equal(prependOf(loaded[0], historyRows([message(7)], [], OPTIONS)), null);
  assert.equal(prependOf(null, loaded), null);
});

test("angesagt werden nur neue Nachrichten anderer, die es noch gibt", () => {
  const messages = [message(1), message(2, { author: BEN }), message(3), message(4, { body: "", deletedAt: at(1) })];
  assert.deepEqual(
    arrivedSince(messages, 1, BEN.id).map((entry) => entry.seq),
    [3],
  );
  assert.deepEqual(arrivedSince(messages, 4, BEN.id), []);
});

test("die Ansage ist eine Zeile und endet nach der Grenze", () => {
  assert.equal(summarize("  eins\n\nzwei   drei ", 40), "eins zwei drei");
  assert.equal(summarize("abcdef", 3), "abc…");
  // Gezählt wird in Zeichen, nicht in Code-Einheiten.
  assert.equal(summarize("👍👍👍", 2), "👍👍…");
});
