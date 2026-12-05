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

test("ein Entwurf gehört zu seiner Konversation und zu seinem Account", () => {
  writeDraft("a1", "c1", "halb fertig");
  assert.equal(readDraft("a1", "c1"), "halb fertig");
  assert.equal(readDraft("a1", "c2"), "");
  assert.equal(readDraft("a2", "c1"), "");
});

test("ein geleertes Feld hinterlässt keinen Eintrag", () => {
  writeDraft("a1", "c1", "weg damit");
  writeDraft("a1", "c1", "");
  assert.equal(readDraft("a1", "c1"), "");
  assert.equal(window.localStorage.length, 0);
});

test("Leerraum am Rand gehört zum Entwurf, solange getippt wird", () => {
  writeDraft("a1", "c1", "  Zeile\n");
  assert.equal(readDraft("a1", "c1"), "  Zeile\n");
});

test("ohne Speicher gibt es keinen Entwurf, und nichts scheitert", () => {
  globalThis.window = {
    get localStorage() {
      throw new DOMException("denied", "SecurityError");
    },
  };
  writeDraft("a1", "c1", "verloren");
  writeDraft("a1", "c1", "");
  assert.equal(readDraft("a1", "c1"), "");
});
