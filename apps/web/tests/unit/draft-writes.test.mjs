import assert from "node:assert/strict";
import test from "node:test";
import { noteWrite, noWrites, withWritesSince } from "../../src/lib/draft-writes.ts";

const saved = (conversationId, text) => ({ conversationId, threadRootId: null, text });
const texts = (list) => list.map((draft) => draft.text);

test("a list whose fetch began before a draft was saved or deleted shows it all the same", () => {
  const writes = noWrites();
  noteWrite(writes, "s1", "c1", saved("c1", "before the fetch"));
  const before = writes.count;
  noteWrite(writes, "s1", "c2", saved("c2", "saved meanwhile"));
  noteWrite(writes, "s1", "c3", saved("c3", "begun meanwhile"));
  noteWrite(writes, "s1", "c4", null);
  const fetched = [saved("c1", "changed elsewhere"), saved("c2", "old"), saved("c4", "deleted meanwhile")];
  assert.deepEqual(texts(withWritesSince(writes, before, "s1", fetched)), [
    "changed elsewhere",
    "saved meanwhile",
    "begun meanwhile",
  ]);
  assert.deepEqual(texts(fetched), ["changed elsewhere", "old", "deleted meanwhile"], "the answer stays as it is");
});

test("only the last write of a place counts, and only in its Space", () => {
  const writes = noWrites();
  noteWrite(writes, "s1", "c1", saved("c1", "first"));
  noteWrite(writes, "s1", "c1", null);
  noteWrite(writes, "s2", "c2", saved("c2", "elsewhere"));
  assert.deepEqual(texts(withWritesSince(writes, 0, "s1", [saved("c1", "first")])), []);
  assert.deepEqual(texts(withWritesSince(writes, 0, "s2", [])), ["elsewhere"]);
  assert.deepEqual(texts(withWritesSince(writes, writes.count, "s1", [saved("c1", "since")])), ["since"]);
});
