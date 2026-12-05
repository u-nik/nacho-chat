import assert from "node:assert/strict";
import test from "node:test";
import { failed, pendingOutgoing, queued, retried, settled } from "../../src/lib/outbox.ts";

const NOW = new Date("2030-03-05T12:00:00Z");

test("eine gesendete Nachricht wartet unter ihrer Client-ID, und zwar einmal", () => {
  const outbox = queued([], "a", "Hallo", NOW);
  assert.deepEqual(outbox, [
    { clientId: "a", body: "Hallo", createdAt: "2030-03-05T12:00:00.000Z", status: "sending", error: null },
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
