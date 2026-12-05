import assert from "node:assert/strict";
import test from "node:test";
import { spaceBySlug, startSpace } from "../../src/lib/spaces.ts";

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
