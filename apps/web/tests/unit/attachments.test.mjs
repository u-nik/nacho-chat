import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  allReady,
  attachmentPlace,
  conversationsWithAttachments,
  outgoingAttachments,
  placesWithBlocked,
  placesWithout,
  readyFiles,
  sortOffer,
  started,
  takesAttachments,
  withFailure,
  withFileId,
  withoutAttachment,
  withProgress,
  withReady,
  withRetry,
} from "../../src/lib/attachments.ts";

const file = (name, size = 10) => ({ name, size });

test("das Eingabefeld eines Threads hält seine Dateien getrennt von dem der Konversation", () => {
  assert.deepEqual(attachmentPlace("s1", "c1", null), { key: "c1", spaceId: "s1", conversationId: "c1" });
  assert.deepEqual(attachmentPlace("s1", "c1", "m1"), { key: "c1:m1", spaceId: "s1", conversationId: "c1" });
});

const placed = (spaceId, conversationId, threadRootId, names) => {
  const place = attachmentPlace(spaceId, conversationId, threadRootId);
  return [place.key, { ...place, items: names.map((name, index) => started(`${place.key}-${index}`, file(name))) }];
};

test("jede Konversation mit Dateien zählt einmal, auch wenn sie an ihren Threads hängen", () => {
  const places = Object.fromEntries([
    placed("s1", "c1", null, ["a.txt"]),
    placed("s1", "c1", "m1", ["b.txt"]),
    placed("s2", "c2", "m2", ["c.txt"]),
  ]);
  assert.deepEqual(conversationsWithAttachments(places), [
    { spaceId: "s1", conversationId: "c1" },
    { spaceId: "s2", conversationId: "c2" },
  ]);
  assert.deepEqual(conversationsWithAttachments({}), []);
});

test("mit einer Konversation fallen die Dateien an ihr und an ihren Threads weg, die übrigen bleiben", () => {
  const places = Object.fromEntries([
    placed("s1", "c1", null, ["a.txt", "b.txt"]),
    placed("s1", "c1", "m1", ["c.txt"]),
    placed("s1", "c2", null, ["d.txt"]),
  ]);
  const { places: kept, dropped } = placesWithout(places, "c1");
  assert.deepEqual(Object.keys(kept), ["c2"]);
  assert.deepEqual(
    dropped.map((entry) => entry.name),
    ["a.txt", "b.txt", "c.txt"],
  );
  assert.deepEqual(placesWithout(places, "c9"), { places, dropped: [] });
});

test("ein Eingabefeld hat nur eine Konversation, der die Person angehört und die nicht archiviert ist", () => {
  const membership = { lastReadSeq: 0 };
  assert.equal(takesAttachments({ membership, archivedAt: null }), true);
  assert.equal(takesAttachments({ membership, archivedAt: "2026-12-01T10:00:00Z" }), false);
  // Ein öffentlicher Channel, den die Person nur ansieht.
  assert.equal(takesAttachments({ membership: null, archivedAt: null }), false);
  // Nicht mehr in der eigenen Liste: gelöscht, verlassen oder entfernt.
  assert.equal(takesAttachments(undefined), false);
});

test("angenommen wird, was der Server annähme: nichts Leeres, nichts zu Großes", () => {
  const offer = sortOffer(0, [
    file("a.txt"),
    file("leer.txt", 0),
    file("riesig.iso", LIMITS.fileSize + 1),
    file("b.txt"),
  ]);
  assert.deepEqual(
    offer.accepted.map((entry) => entry.name),
    ["a.txt", "b.txt"],
  );
  assert.deepEqual(offer.refused, [
    { name: "leer.txt", reason: "empty" },
    { name: "riesig.iso", reason: "too_large" },
  ]);
});

test("über die Höchstzahl je Nachricht hinaus nimmt das Feld nichts mehr an", () => {
  const many = Array.from({ length: 4 }, (_, index) => file(`${index}.txt`));
  const offer = sortOffer(LIMITS.attachmentsPerMessage - 2, many);
  assert.deepEqual(
    offer.accepted.map((entry) => entry.name),
    ["0.txt", "1.txt"],
  );
  assert.deepEqual(offer.refused, [
    { name: "2.txt", reason: "too_many" },
    { name: "3.txt", reason: "too_many" },
  ]);
  // Eine abgelehnte Datei nimmt keiner brauchbaren den Platz.
  const mixed = sortOffer(LIMITS.attachmentsPerMessage - 1, [file("leer.txt", 0), file("gut.txt")]);
  assert.deepEqual(
    mixed.accepted.map((entry) => entry.name),
    ["gut.txt"],
  );
});

test("ein Upload läuft von angemeldet über hochgeladen bis bereit", () => {
  let list = [started("l1", file("a.txt", 100))];
  assert.deepEqual(list[0], {
    localId: "l1",
    name: "a.txt",
    size: 100,
    status: "uploading",
    progress: 0,
    fileId: null,
    error: null,
  });
  assert.equal(allReady(list), false);
  list = withFileId(list, "l1", "f1");
  list = withProgress(list, "l1", 0.4);
  assert.equal(list[0].progress, 0.4);
  list = withReady(list, "l1");
  assert.deepEqual([list[0].status, list[0].progress, list[0].fileId], ["ready", 1, "f1"]);
  assert.equal(allReady(list), true);
  assert.deepEqual(outgoingAttachments(list), [{ id: "f1", name: "a.txt", size: 100 }]);
});

test("der Fortschritt läuft nur vorwärts, bleibt zwischen 0 und 1 und ändert nach dem Ende nichts mehr", () => {
  let list = withProgress([started("l1", file("a.txt"))], "l1", 0.6);
  assert.equal(withProgress(list, "l1", 0.2)[0].progress, 0.6);
  assert.equal(withProgress(list, "l1", 7)[0].progress, 1);
  assert.equal(withProgress(list, "l1", -1)[0].progress, 0.6);
  list = withFailure(list, "l1", new Error("weg"));
  assert.equal(withProgress(list, "l1", 0.9)[0].progress, 0.6);
});

test("eine gescheiterte Datei hält die Nachricht auf, bis sie wiederholt oder entfernt ist", () => {
  const error = new Error("keine Verbindung");
  let list = [started("l1", file("a.txt")), started("l2", file("b.txt"))];
  list = withReady(withFileId(list, "l1", "f1"), "l1");
  list = withFailure(withFileId(list, "l2", "f2"), "l2", error);
  assert.deepEqual([list[1].status, list[1].error], ["failed", error]);
  assert.equal(allReady(list), false);
  // Hinaus ginge nur, was hochgeladen ist.
  assert.deepEqual(outgoingAttachments(list), [{ id: "f1", name: "a.txt", size: 10 }]);

  const retried = withRetry(list, "l2");
  assert.deepEqual(
    [retried[1].status, retried[1].progress, retried[1].fileId, retried[1].error],
    ["uploading", 0, null, null],
  );
  assert.equal(allReady(withoutAttachment(list, "l2")), true);
});

test("eine blockierte Datei geht nicht mit hinaus und hält die Nachricht auf, bis sie entfernt ist", () => {
  const place = attachmentPlace("s1", "c1", null);
  let list = [started("l1", file("a.txt")), started("l2", file("virus.com"))];
  list = withReady(withFileId(list, "l1", "f1"), "l1");
  list = withReady(withFileId(list, "l2", "f2"), "l2");
  const other = placed("s1", "c2", null, ["b.txt"]);
  const places = { [place.key]: { ...place, items: list }, [other[0]]: other[1] };

  const blocked = placesWithBlocked(places, "f2");
  const items = blocked[place.key].items;
  assert.deepEqual(
    items.map((entry) => entry.status),
    ["ready", "blocked"],
  );
  assert.equal(allReady(items), false);
  assert.deepEqual(outgoingAttachments(items), [{ id: "f1", name: "a.txt", size: 10 }]);
  // Die übrigen Felder bleiben, wie sie sind, und ohne die Datei bleibt alles beim Alten.
  assert.equal(blocked[other[0]], places[other[0]]);
  assert.equal(placesWithBlocked(places, "anders"), places);
  assert.equal(allReady(withoutAttachment(items, "l2")), true);
});

test("nach einem Abriss fragen nur die hochgeladenen Dateien nach, die noch als bereit gelten", () => {
  const place = attachmentPlace("s1", "c1", null);
  let list = [started("l1", file("a.txt")), started("l2", file("virus.com")), started("l3", file("läuft.txt"))];
  list = withReady(withFileId(list, "l1", "f1"), "l1");
  list = withReady(withFileId(list, "l2", "f2"), "l2");
  list = withFileId(list, "l3", "f3");
  const other = attachmentPlace("s2", "c2", "r1");
  const places = placesWithBlocked(
    {
      [place.key]: { ...place, items: list },
      [other.key]: { ...other, items: withReady(withFileId([started("l4", file("b.txt"))], "l4", "f4"), "l4") },
    },
    "f2",
  );
  assert.deepEqual(readyFiles(places), [
    { spaceId: "s1", fileId: "f1" },
    { spaceId: "s2", fileId: "f4" },
  ]);
});

test("kommt die Sperre vor der Antwort auf die Bestätigung, bleibt die Datei blockiert", () => {
  const place = attachmentPlace("s1", "c1", null);
  const places = { [place.key]: { ...place, items: withFileId([started("l1", file("virus.com"))], "l1", "f1") } };
  const items = withReady(placesWithBlocked(places, "f1")[place.key].items, "l1");
  assert.equal(items[0].status, "blocked");
  assert.deepEqual(outgoingAttachments(items), []);
});

test("ohne Dateien steht dem Senden nichts im Weg, und eine Änderung an einer unbekannten Datei ändert nichts", () => {
  assert.equal(allReady([]), true);
  const list = [started("l1", file("a.txt"))];
  assert.deepEqual(withReady(list, "anders"), list);
  assert.deepEqual(withoutAttachment(list, "anders"), list);
});
