import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { readDraft, writeDraft } from "../../src/lib/message-drafts.ts";

// Just as much Web Storage as storage.ts uses.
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

test("a draft belongs to its conversation and to its account", () => {
  writeDraft("a1", "c1", draft("halb fertig"));
  assert.deepEqual(readDraft("a1", "c1"), draft("halb fertig"));
  assert.deepEqual(readDraft("a1", "c2"), draft(""));
  assert.deepEqual(readDraft("a2", "c1"), draft(""));
});

test("the composer of a thread has its own draft", () => {
  writeDraft("a1", "c1", draft("im Channel"));
  writeDraft("a1", { conversationId: "c1", threadRootId: "n1" }, draft("im Thread"));
  assert.equal(readDraft("a1", "c1").text, "im Channel");
  assert.equal(readDraft("a1", { conversationId: "c1", threadRootId: "n1" }).text, "im Thread");
  assert.equal(readDraft("a1", { conversationId: "c1", threadRootId: "n2" }).text, "");
});

test("whoever the draft mentions is kept with it", () => {
  writeDraft("a1", "c1", draft("Hallo @Ada", [ADA]));
  assert.deepEqual(readDraft("a1", "c1"), draft("Hallo @Ada", [ADA]));
});

test("a draft from before mentions is its text, even if it looks like JSON", () => {
  window.localStorage.setItem("nacho-a1-draft:c1", "noch von früher");
  assert.deepEqual(readDraft("a1", "c1"), draft("noch von früher"));
  window.localStorage.setItem("nacho-a1-draft:c1", '{"a": 1}');
  assert.deepEqual(readDraft("a1", "c1"), draft('{"a": 1}'));
  window.localStorage.setItem("nacho-a1-draft:c1", "[1]");
  assert.deepEqual(readDraft("a1", "c1"), draft("[1]"));
});

test("a pick that is not a valid one is dropped on read", () => {
  const stored = { text: "x", picks: [ADA, { kind: "bot", id: "b", name: "B" }, null, { kind: "member", id: 5 }] };
  window.localStorage.setItem("nacho-a1-draft:c1", JSON.stringify(stored));
  assert.deepEqual(readDraft("a1", "c1"), draft("x", [ADA]));
});

test("a cleared field leaves no entry", () => {
  writeDraft("a1", "c1", draft("weg damit"));
  writeDraft("a1", "c1", draft(""));
  assert.deepEqual(readDraft("a1", "c1"), draft(""));
  assert.equal(window.localStorage.length, 0);
});

test("whitespace at the edges belongs to the draft while typing", () => {
  writeDraft("a1", "c1", draft("  Zeile\n"));
  assert.equal(readDraft("a1", "c1").text, "  Zeile\n");
});

test("without storage there is no draft, and nothing fails", () => {
  globalThis.window = {
    get localStorage() {
      throw new DOMException("denied", "SecurityError");
    },
  };
  writeDraft("a1", "c1", draft("verloren"));
  writeDraft("a1", "c1", draft(""));
  assert.deepEqual(readDraft("a1", "c1"), draft(""));
});
