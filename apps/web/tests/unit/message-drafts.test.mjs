import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import {
  changedPlace,
  deviceDraft,
  deviceDrafts,
  draftOf,
  placeKey,
  placeOf,
  sameDraft,
  savedContent,
  withDraft,
  writeDeviceDraft,
} from "../../src/lib/message-drafts.ts";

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

const draft = (text, ranges = [], known = []) => ({ text, mentions: { ranges, known } });
const ADA = { kind: "member", id: "m-ada", name: "Ada" };
const TWIN = { kind: "member", id: "m-twin", name: "Ada" };

// What the device keeps next to the text.
const STATE = { spaceId: "s1", version: "v1", changedAt: 1000, saved: true, files: 0, ownFiles: false };
// The same for an entry of a version that kept nothing but the text.
const UNKNOWN = { spaceId: null, version: null, changedAt: 0, saved: false, files: 0, ownFiles: false };

const THREAD = placeKey({ conversationId: "c1", threadRootId: "n1" });

test("a place is one word: the conversation, or that and the thread", () => {
  assert.equal(placeKey({ conversationId: "c1", threadRootId: null }), "c1");
  assert.equal(THREAD, "c1:n1");
  assert.deepEqual(placeOf("c1"), { conversationId: "c1", threadRootId: null });
  assert.deepEqual(placeOf("c1:n1"), { conversationId: "c1", threadRootId: "n1" });
});

test("a draft belongs to its place and to its account", () => {
  writeDeviceDraft("a1", "c1", { ...draft("im Channel"), ...STATE });
  writeDeviceDraft("a1", THREAD, { ...draft("im Thread"), ...STATE, version: null, saved: false });
  assert.deepEqual(
    deviceDrafts("a1"),
    new Map([
      ["c1", { ...draft("im Channel"), ...STATE }],
      ["c1:n1", { ...draft("im Thread"), ...STATE, version: null, saved: false }],
    ]),
  );
  assert.equal(deviceDraft("a1", "c2"), null);
  assert.deepEqual(deviceDrafts("a2"), new Map());
});

test("whoever the draft mentions is kept with it, at their place", () => {
  const twins = {
    ...draft(
      "@Ada und @Ada",
      [
        { ...ADA, at: 0 },
        { ...TWIN, at: 9 },
      ],
      [TWIN, ADA],
    ),
    ...STATE,
  };
  writeDeviceDraft("a1", "c1", twins);
  assert.deepEqual(deviceDraft("a1", "c1"), twins);
  // The previous version reads the text and the picks.
  const stored = JSON.parse(window.localStorage.getItem("nacho-a1-draft:c1"));
  assert.equal(stored.text, twins.text);
  assert.deepEqual(stored.picks, [TWIN, ADA]);
});

test("what an older version kept is read, without a Space and as not saved", () => {
  const { localStorage } = window;
  // Without a server that knows drafts.
  localStorage.setItem(
    "nacho-a1-draft:c1",
    JSON.stringify({ text: "Hallo @Ada", picks: [ADA], ranges: [{ ...ADA, at: 6 }] }),
  );
  assert.deepEqual(deviceDraft("a1", "c1"), { ...draft("Hallo @Ada", [{ ...ADA, at: 6 }], [ADA]), ...UNKNOWN });
  // With picks only: they stand at their names.
  localStorage.setItem("nacho-a1-draft:c1", JSON.stringify({ text: "Hallo @Ada", picks: [ADA] }));
  assert.deepEqual(deviceDraft("a1", "c1"), { ...draft("Hallo @Ada", [{ ...ADA, at: 6 }], [ADA]), ...UNKNOWN });
  // From before mentions: the text, even if it looks like JSON.
  for (const text of ["noch von früher", '{"a": 1}', "[1]"]) {
    localStorage.setItem("nacho-a1-draft:c1", text);
    assert.deepEqual(deviceDraft("a1", "c1"), { ...draft(text), ...UNKNOWN });
  }
});

test("what does not hold is dropped on read", () => {
  const stored = {
    text: "Hallo @Ada",
    picks: [ADA, { kind: "bot", id: "b", name: "B" }, null, { kind: "member", id: 5 }],
    ranges: [
      { ...ADA, at: 0 },
      { ...ADA, at: 6 },
      { ...ADA, at: 6.5 },
    ],
    space: "s1",
    version: 7,
    changedAt: "gestern",
    saved: "ja",
    files: -1,
  };
  window.localStorage.setItem("nacho-a1-draft:c1", JSON.stringify(stored));
  assert.deepEqual(deviceDraft("a1", "c1"), {
    ...draft("Hallo @Ada", [{ ...ADA, at: 6 }], [ADA]),
    ...UNKNOWN,
    spaceId: "s1",
  });
});

test("whitespace at the edges belongs to the draft while typing", () => {
  writeDeviceDraft("a1", "c1", { ...draft("  Zeile\n"), ...STATE });
  assert.equal(deviceDraft("a1", "c1").text, "  Zeile\n");
});

test("a draft that is gone leaves no entry", () => {
  writeDeviceDraft("a1", "c1", { ...draft("weg damit"), ...STATE });
  writeDeviceDraft("a1", "c1", null);
  assert.equal(deviceDraft("a1", "c1"), null);
  assert.equal(window.localStorage.length, 0);
});

test("without storage there is no draft, and nothing fails", () => {
  globalThis.window = {
    get localStorage() {
      throw new DOMException("denied", "SecurityError");
    },
  };
  writeDeviceDraft("a1", "c1", { ...draft("verloren"), ...STATE });
  writeDeviceDraft("a1", "c1", null);
  assert.equal(deviceDraft("a1", "c1"), null);
  assert.deepEqual(deviceDrafts("a1"), new Map());
});

test("another tab names the place it changed, and only for this account", () => {
  assert.equal(changedPlace("a1", "nacho-a1-draft:c1:n1"), "c1:n1");
  assert.equal(changedPlace("a1", "nacho-a2-draft:c1"), null);
  assert.equal(changedPlace("a1", "nacho-a1-theme"), null);
});

const saved = (conversationId, text, more = {}) => ({
  conversationId,
  threadRootId: null,
  text,
  mentions: [],
  fileCount: 0,
  version: `v-${text}`,
  changedAt: "2030-03-06T08:00:00.000Z",
  ...more,
});

test("the server's draft has its names where they stand, and those are known", () => {
  const mentions = [
    { ...ADA, at: 6 },
    { ...TWIN, at: 2 },
  ];
  assert.deepEqual(draftOf(saved("c1", "Hallo @Ada", { mentions })), draft("Hallo @Ada", [{ ...ADA, at: 6 }], [ADA]));
});

test("the server gets the text as it is and at most 100 names", () => {
  const ranges = Array.from({ length: 101 }, (_, index) => ({ ...ADA, at: index * 5 }));
  const content = savedContent(draft("@Ada ".repeat(101), ranges, [ADA]));
  assert.equal(content.text, "@Ada ".repeat(101));
  assert.equal(content.mentions.length, 100);
  assert.deepEqual(content.mentions[1], { ...ADA, at: 5 });
});

test("two drafts are the same with the same text and the same names in it", () => {
  const named = draft("@Ada", [{ ...ADA, at: 0 }], [ADA]);
  assert.equal(sameDraft(named, draft("@Ada", [{ ...ADA, at: 0 }], [TWIN])), true, "what the field knows besides");
  assert.equal(sameDraft(named, draft("@Ada")), false);
  assert.equal(sameDraft(named, draft("@Ada", [{ ...TWIN, at: 0 }])), false);
  assert.equal(sameDraft(named, draft("@Ada ", [{ ...ADA, at: 0 }])), false);
});

test("the list takes over what the server has of a place now", () => {
  const list = [saved("c1", "eins"), saved("c2", "zwei")];
  assert.deepEqual(withDraft(list, "c1", saved("c1", "neu")), [saved("c1", "neu"), saved("c2", "zwei")]);
  assert.deepEqual(withDraft(list, "c3", saved("c3", "drei")), [...list, saved("c3", "drei")]);
  assert.deepEqual(withDraft(list, "c2", null), [saved("c1", "eins")]);
  assert.deepEqual(withDraft(list, "c1:n1", null), list);
});
