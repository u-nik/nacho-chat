import assert from "node:assert/strict";
import test from "node:test";
import { collectPages, prependListItem, removeListItem, replaceListItem } from "../../src/lib/lists.ts";

function list() {
  return {
    pages: [
      { items: [{ id: "a", name: "Ada" }], nextCursor: "c1" },
      { items: [{ id: "b", name: "Ben" }], nextCursor: null },
    ],
    pageParams: [null, "c1"],
  };
}

function ids(data) {
  return data.pages.map((page) => page.items.map((entry) => entry.id));
}

test("the response of an action replaces the entry on its page", () => {
  const before = list();
  const after = replaceListItem(before, { id: "b", name: "Benjamin" });
  assert.deepEqual(ids(after), [["a"], ["b"]]);
  assert.equal(after.pages[1].items[0].name, "Benjamin");
  assert.equal(after.pages[1].nextCursor, null);
  assert.deepEqual(after.pageParams, [null, "c1"]);
  assert.equal(before.pages[1].items[0].name, "Ben", "the old state stays untouched");
});

test("an unknown entry does not change the list, a missing list stays missing", () => {
  const before = list();
  assert.equal(replaceListItem(before, { id: "x", name: "Fremd" }), before);
  assert.equal(removeListItem(before, "x"), before);
  assert.equal(replaceListItem(undefined, { id: "a" }), undefined);
  assert.equal(removeListItem(undefined, "a"), undefined);
  assert.equal(prependListItem(undefined, { id: "a" }), undefined);
});

test("a removed entry disappears, the pages stay", () => {
  const after = removeListItem(list(), "a");
  assert.deepEqual(ids(after), [[], ["b"]]);
  assert.equal(after.pages[0].nextCursor, "c1");
});

test("a new entry goes at the start of the first page", () => {
  const after = prependListItem(list(), { id: "n", name: "Neu" });
  assert.deepEqual(ids(after), [["n", "a"], ["b"]]);
});

test("an already known entry is replaced instead of duplicated", () => {
  const after = prependListItem(list(), { id: "b", name: "Benjamin" });
  assert.deepEqual(ids(after), [["a"], ["b"]]);
  assert.equal(after.pages[1].items[0].name, "Benjamin");
});

test("a list needed as a whole follows the cursor to the end", async () => {
  const pages = new Map([
    [null, { items: ["a", "b"], nextCursor: "c1" }],
    ["c1", { items: [], nextCursor: "c2" }],
    ["c2", { items: ["c"], nextCursor: null }],
  ]);
  const asked = [];
  const items = await collectPages(async (cursor) => {
    asked.push(cursor);
    return pages.get(cursor);
  });
  assert.deepEqual(items, ["a", "b", "c"]);
  assert.deepEqual(asked, [null, "c1", "c2"]);
});

test("a response without a cursor ends the list", async () => {
  let calls = 0;
  const items = await collectPages(async () => {
    calls += 1;
    return { items: ["a"] };
  });
  assert.deepEqual(items, ["a"]);
  assert.equal(calls, 1);
});

test("if a page fails, the list fails", async () => {
  const failure = new Error("page missing");
  await assert.rejects(
    collectPages(async (cursor) => {
      if (cursor !== null) {
        throw failure;
      }
      return { items: ["a"], nextCursor: "c1" };
    }),
    failure,
  );
});

test("a supplied first page is not fetched again, the list is read on from it", async () => {
  const asked = [];
  const items = await collectPages(
    async (cursor) => {
      asked.push(cursor);
      return { items: ["c"], nextCursor: null };
    },
    { items: ["a", "b"], nextCursor: "c1" },
  );
  assert.deepEqual(items, ["a", "b", "c"]);
  assert.deepEqual(asked, ["c1"]);

  const complete = await collectPages(
    async () => {
      throw new Error("not needed");
    },
    { items: ["a"], nextCursor: null },
  );
  assert.deepEqual(complete, ["a"]);
});
