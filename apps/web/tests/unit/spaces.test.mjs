import assert from "node:assert/strict";
import test from "node:test";
import { shownSpace, spaceBySlug, startSpace, withoutSpace, withSpace, withSpaceChange } from "../../src/lib/spaces.ts";

function space(id, slug, deletion = null) {
  return { id, slug, deletion };
}

const SPACES = [space("s1", "alpha"), space("s2", "beta"), space("s3", "gamma", { purgeAt: "2030-01-01T00:00:00Z" })];

test("der aktive Space ist der mit dem Kurznamen aus der Adresse", () => {
  assert.equal(spaceBySlug(SPACES, "beta")?.id, "s2");
  assert.equal(spaceBySlug(SPACES, "Beta"), null);
  assert.equal(spaceBySlug(SPACES, "fremd"), null);
  assert.equal(spaceBySlug([], "alpha"), null);
});

test("gezeigt wird der Space der Adresse, nie der erste der Liste", () => {
  assert.equal(shownSpace(SPACES, "beta")?.id, "s2");
  assert.equal(shownSpace(SPACES, "alpha")?.id, "s1");
  // Ohne Space in der Adresse (Startseite, Profil) zeigt die Anwendung keinen.
  assert.equal(shownSpace(SPACES, null), null);
  assert.equal(shownSpace(SPACES, "fremd"), null);
  // Ein gelöschter Space zeigt keine Konversationen.
  assert.equal(shownSpace(SPACES, "gamma"), null);
  assert.equal(shownSpace([], "alpha"), null);
});

test("die Startseite führt in den zuletzt geöffneten Space", () => {
  assert.equal(startSpace(SPACES, "s2")?.id, "s2");
});

test("ohne gemerkten Space oder nach dem Austritt gilt der erste", () => {
  assert.equal(startSpace(SPACES, null)?.id, "s1");
  assert.equal(startSpace(SPACES, "nicht-mehr-mitglied")?.id, "s1");
});

test("ein gelöschter Space ist kein Ziel, auch wenn er der letzte war", () => {
  assert.equal(startSpace(SPACES, "s3")?.id, "s1");
  assert.equal(startSpace([space("s3", "gamma", { purgeAt: "2030-01-01T00:00:00Z" })], "s3"), null);
});

test("ohne Space gibt es kein Ziel", () => {
  assert.equal(startSpace([], "s1"), null);
});

test("die Antwort einer Aktion ersetzt den Space in der Liste, ein neuer steht am Ende", () => {
  const list = { items: SPACES };
  const renamed = withSpace(list, { ...space("s2", "beta"), name: "Neu" });
  assert.deepEqual(
    renamed.items.map((entry) => entry.id),
    ["s1", "s2", "s3"],
  );
  assert.equal(renamed.items[1].name, "Neu");
  assert.deepEqual(
    withSpace(list, space("s4", "delta")).items.map((entry) => entry.id),
    ["s1", "s2", "s3", "s4"],
  );
  assert.equal(SPACES[1].name, undefined, "der alte Stand bleibt unberührt");
});

test("ein verlassener Space fällt aus der Liste", () => {
  assert.deepEqual(
    withoutSpace({ items: SPACES }, "s1").items.map((entry) => entry.id),
    ["s2", "s3"],
  );
  assert.deepEqual(withoutSpace({ items: SPACES }, "fremd").items, SPACES);
});

test("Löschen und Wiederherstellen ändern nur den betroffenen Space", () => {
  const deletion = { deletedAt: "2030-01-01T00:00:00Z", purgeAt: "2030-01-31T00:00:00Z" };
  const deleted = withSpaceChange({ items: SPACES }, "s1", (entry) => ({ ...entry, deletion }));
  assert.equal(startSpace(deleted.items, "s1")?.id, "s2");
  assert.equal(deleted.items[1], SPACES[1]);
  const restored = withSpaceChange(deleted, "s1", (entry) => ({ ...entry, deletion: null }));
  assert.equal(startSpace(restored.items, "s1")?.id, "s1");
});

test("ohne geladene Liste gibt es nichts einzutragen", () => {
  assert.equal(withSpace(undefined, space("s1", "alpha")), undefined);
  assert.equal(withoutSpace(undefined, "s1"), undefined);
  assert.equal(
    withSpaceChange(undefined, "s1", (entry) => entry),
    undefined,
  );
});
