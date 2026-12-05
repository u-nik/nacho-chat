import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { readDraft, writeDraft } from "../../src/lib/message-drafts.ts";

// Gerade so viel Web Storage, wie storage.ts verwendet.
function fakeStorage() {
  const entries = new Map();
  return {
    get length() {
      return entries.size;
    },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
  };
}

beforeEach(() => {
  globalThis.window = { localStorage: fakeStorage() };
});

afterEach(() => {
  delete globalThis.window;
});

const draft = (text, picks = []) => ({ text, picks });
const ADA = { kind: "member", id: "m-ada", name: "Ada" };

test("ein Entwurf gehört zu seiner Konversation und zu seinem Account", () => {
  writeDraft("a1", "c1", draft("halb fertig"));
  assert.deepEqual(readDraft("a1", "c1"), draft("halb fertig"));
  assert.deepEqual(readDraft("a1", "c2"), draft(""));
  assert.deepEqual(readDraft("a2", "c1"), draft(""));
});

test("das Eingabefeld eines Threads hat seinen eigenen Entwurf", () => {
  writeDraft("a1", "c1", draft("im Channel"));
  writeDraft("a1", { conversationId: "c1", threadRootId: "n1" }, draft("im Thread"));
  assert.equal(readDraft("a1", "c1").text, "im Channel");
  assert.equal(readDraft("a1", { conversationId: "c1", threadRootId: "n1" }).text, "im Thread");
  assert.equal(readDraft("a1", { conversationId: "c1", threadRootId: "n2" }).text, "");
});

test("wen der Entwurf erwähnt, bleibt mit ihm erhalten", () => {
  writeDraft("a1", "c1", draft("Hallo @Ada", [ADA]));
  assert.deepEqual(readDraft("a1", "c1"), draft("Hallo @Ada", [ADA]));
});

test("ein Entwurf aus der Zeit vor den Mentions ist sein Text, auch wenn er wie JSON aussieht", () => {
  window.localStorage.setItem("nacho-a1-draft:c1", "noch von früher");
  assert.deepEqual(readDraft("a1", "c1"), draft("noch von früher"));
  window.localStorage.setItem("nacho-a1-draft:c1", '{"a": 1}');
  assert.deepEqual(readDraft("a1", "c1"), draft('{"a": 1}'));
  window.localStorage.setItem("nacho-a1-draft:c1", "[1]");
  assert.deepEqual(readDraft("a1", "c1"), draft("[1]"));
});

test("eine Auswahl, die keine ist, fällt beim Lesen weg", () => {
  const stored = { text: "x", picks: [ADA, { kind: "bot", id: "b", name: "B" }, null, { kind: "member", id: 5 }] };
  window.localStorage.setItem("nacho-a1-draft:c1", JSON.stringify(stored));
  assert.deepEqual(readDraft("a1", "c1"), draft("x", [ADA]));
});

test("ein geleertes Feld hinterlässt keinen Eintrag", () => {
  writeDraft("a1", "c1", draft("weg damit"));
  writeDraft("a1", "c1", draft(""));
  assert.deepEqual(readDraft("a1", "c1"), draft(""));
  assert.equal(window.localStorage.length, 0);
});

test("Leerraum am Rand gehört zum Entwurf, solange getippt wird", () => {
  writeDraft("a1", "c1", draft("  Zeile\n"));
  assert.equal(readDraft("a1", "c1").text, "  Zeile\n");
});

test("ohne Speicher gibt es keinen Entwurf, und nichts scheitert", () => {
  globalThis.window = {
    get localStorage() {
      throw new DOMException("denied", "SecurityError");
    },
  };
  writeDraft("a1", "c1", draft("verloren"));
  writeDraft("a1", "c1", draft(""));
  assert.deepEqual(readDraft("a1", "c1"), draft(""));
});
