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

test("die Antwort einer Aktion ersetzt den Eintrag auf seiner Seite", () => {
  const before = list();
  const after = replaceListItem(before, { id: "b", name: "Benjamin" });
  assert.deepEqual(ids(after), [["a"], ["b"]]);
  assert.equal(after.pages[1].items[0].name, "Benjamin");
  assert.equal(after.pages[1].nextCursor, null);
  assert.deepEqual(after.pageParams, [null, "c1"]);
  assert.equal(before.pages[1].items[0].name, "Ben", "der alte Stand bleibt unberührt");
});

test("ein unbekannter Eintrag ändert die Liste nicht, eine fehlende Liste bleibt fehlend", () => {
  const before = list();
  assert.equal(replaceListItem(before, { id: "x", name: "Fremd" }), before);
  assert.equal(removeListItem(before, "x"), before);
  assert.equal(replaceListItem(undefined, { id: "a" }), undefined);
  assert.equal(removeListItem(undefined, "a"), undefined);
  assert.equal(prependListItem(undefined, { id: "a" }), undefined);
});

test("ein entfernter Eintrag verschwindet, die Seiten bleiben", () => {
  const after = removeListItem(list(), "a");
  assert.deepEqual(ids(after), [[], ["b"]]);
  assert.equal(after.pages[0].nextCursor, "c1");
});

test("ein neuer Eintrag steht am Anfang der ersten Seite", () => {
  const after = prependListItem(list(), { id: "n", name: "Neu" });
  assert.deepEqual(ids(after), [["n", "a"], ["b"]]);
});

test("ein schon bekannter Eintrag wird ersetzt statt verdoppelt", () => {
  const after = prependListItem(list(), { id: "b", name: "Benjamin" });
  assert.deepEqual(ids(after), [["a"], ["b"]]);
  assert.equal(after.pages[1].items[0].name, "Benjamin");
});

test("eine Liste, die als Ganzes gebraucht wird, folgt dem Cursor bis zum Ende", async () => {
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

test("eine Antwort ohne Cursor beendet die Liste", async () => {
  let calls = 0;
  const items = await collectPages(async () => {
    calls += 1;
    return { items: ["a"] };
  });
  assert.deepEqual(items, ["a"]);
  assert.equal(calls, 1);
});

test("scheitert eine Seite, scheitert die Liste", async () => {
  const failure = new Error("Seite fehlt");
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

test("eine mitgebrachte erste Seite wird nicht noch einmal geholt, die Liste von ihr aus weitergelesen", async () => {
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
      throw new Error("nicht nötig");
    },
    { items: ["a"], nextCursor: null },
  );
  assert.deepEqual(complete, ["a"]);
});
