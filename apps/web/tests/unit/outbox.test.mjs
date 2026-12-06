import assert from "node:assert/strict";
import test from "node:test";
import { failed, isSending, pendingOutgoing, queued, retried, settled } from "../../src/lib/outbox.ts";

const NOW = new Date("2030-03-05T12:00:00Z");

test("eine gesendete Nachricht wartet unter ihrer Client-ID, und zwar einmal", () => {
  const outbox = queued([], "a", "Hallo", NOW);
  assert.deepEqual(outbox, [
    {
      clientId: "a",
      body: "Hallo",
      createdAt: "2030-03-05T12:00:00.000Z",
      status: "sending",
      error: null,
      mentions: [],
      mentionsAll: false,
      attachments: [],
    },
  ]);
  assert.deepEqual(queued(outbox, "a", "Hallo", NOW), outbox);
  assert.deepEqual(
    queued(outbox, "b", "Zweite", NOW).map((entry) => entry.clientId),
    ["a", "b"],
  );
});

test("ein Fehlschlag bleibt mit seinem Grund stehen, ein neuer Versuch läuft unter derselben Client-ID", () => {
  const error = new Error("keine Verbindung");
  const outbox = failed(queued(queued([], "a", "Erste", NOW), "b", "Zweite", NOW), "a", error);
  assert.deepEqual(
    outbox.map((entry) => [entry.clientId, entry.status, entry.error]),
    [
      ["a", "failed", error],
      ["b", "sending", null],
    ],
  );
  assert.deepEqual(
    retried(outbox, "a").map((entry) => [entry.clientId, entry.status, entry.error]),
    [
      ["a", "sending", null],
      ["b", "sending", null],
    ],
  );
});

test("bestätigt oder verworfen wartet die Nachricht nicht mehr", () => {
  const outbox = queued(queued([], "a", "Erste", NOW), "b", "Zweite", NOW);
  assert.deepEqual(
    settled(outbox, "a").map((entry) => entry.clientId),
    ["b"],
  );
  assert.deepEqual(settled(outbox, "fremd"), outbox);
});

test("was schon im Verlauf steht, zeigt sich nicht noch einmal als ausstehend", () => {
  const outbox = queued(queued([], "a", "Erste", NOW), "b", "Zweite", NOW);
  const stored = (clientId, authorId) => ({ clientId, author: { id: authorId } });
  assert.deepEqual(
    pendingOutgoing(outbox, [stored("a", "ich")], "ich").map((entry) => entry.clientId),
    ["b"],
  );
  // Die Client-ID gehört zum Mitglied: Dieselbe bei jemand anderem ist eine andere Nachricht.
  assert.deepEqual(
    pendingOutgoing(outbox, [stored("a", "jemand")], "ich").map((entry) => entry.clientId),
    ["a", "b"],
  );
  assert.deepEqual(pendingOutgoing([], [stored("a", "ich")], "ich"), []);
});

test("auch eine als gescheitert geltende Nachricht wartet nicht mehr, sobald sie im Verlauf steht", () => {
  // Die Antwort ging verloren, die Nachricht kam an: Ohne das stünden sie und „Erneut versuchen“ nebeneinander.
  const outbox = failed(queued(queued([], "a", "Erste", NOW), "b", "Zweite", NOW), "a", new Error("keine Verbindung"));
  const stored = (clientId, authorId) => ({ clientId, author: { id: authorId } });
  assert.deepEqual(
    pendingOutgoing(outbox, [stored("a", "ich")], "ich").map((entry) => [entry.clientId, entry.status]),
    [["b", "sending"]],
  );
  assert.deepEqual(
    pendingOutgoing(outbox, [stored(null, "ich"), stored("c", "ich")], "ich").map((entry) => entry.clientId),
    ["a", "b"],
  );
});

test("unterwegs ist, was gerade gesendet wird; Gescheitertes wartet nur auf die Person", () => {
  const sending = queued([], "a", "Erste", NOW);
  assert.equal(isSending([]), false);
  assert.equal(isSending(sending), true);
  const stuck = failed(sending, "a", new Error("keine Verbindung"));
  assert.equal(isSending(stuck), false);
  assert.equal(isSending(retried(stuck, "a")), true);
  assert.equal(isSending(queued(stuck, "b", "Zweite", NOW)), true);
});

test("eine wartende Nachricht kennt die Namen derer, die sie erwähnt", () => {
  const picked = [{ id: "m1", name: "Ada" }];
  const [entry] = queued([], "a", "Hallo <@m1>", NOW, picked, true);
  assert.deepEqual(entry.mentions, picked);
  assert.equal(entry.mentionsAll, true);
  // Die Liste gehört dem Eintrag: Was das Eingabefeld danach mit seiner Auswahl tut, ändert ihn nicht.
  assert.notEqual(entry.mentions, picked);
});

test("eine Nachricht nimmt ihre Dateien mit in die Warteschlange, auch ohne Text", () => {
  const files = [{ id: "f1", name: "bericht.pdf", size: 2048 }];
  const [entry] = queued([], "a", "", NOW, [], false, files);
  assert.deepEqual(entry.attachments, files);
  assert.equal(entry.body, "");
  // Die Liste gehört dem Eintrag: Was der Aufrufer danach mit seiner tut, ändert ihn nicht.
  files.push({ id: "f2", name: "später.txt", size: 1 });
  assert.equal(entry.attachments.length, 1);
});
