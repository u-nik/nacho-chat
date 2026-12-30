import assert from "node:assert/strict";
import test from "node:test";
import {
  isInUse,
  shownSpace,
  spaceBySlug,
  startSpace,
  withKnownUsage,
  withoutSpace,
  withSpace,
  withSpaceChange,
} from "../../src/lib/spaces.ts";

function space(id, slug, deletion = null) {
  return { id, slug, deletion };
}

const SPACES = [space("s1", "alpha"), space("s2", "beta"), space("s3", "gamma", { purgeAt: "2030-01-01T00:00:00Z" })];

test("the active Space is the one with the slug from the URL", () => {
  assert.equal(spaceBySlug(SPACES, "beta")?.id, "s2");
  assert.equal(spaceBySlug(SPACES, "Beta"), null);
  assert.equal(spaceBySlug(SPACES, "fremd"), null);
  assert.equal(spaceBySlug([], "alpha"), null);
});

test("the Space from the URL is shown, never the first in the list", () => {
  assert.equal(shownSpace(SPACES, "beta")?.id, "s2");
  assert.equal(shownSpace(SPACES, "alpha")?.id, "s1");
  // Without a Space in the URL (start page, profile) the application shows none.
  assert.equal(shownSpace(SPACES, null), null);
  assert.equal(shownSpace(SPACES, "fremd"), null);
  // A deleted Space shows no conversations.
  assert.equal(shownSpace(SPACES, "gamma"), null);
  assert.equal(shownSpace([], "alpha"), null);
});

test("the start page leads to the most recently opened Space", () => {
  assert.equal(startSpace(SPACES, "s2")?.id, "s2");
});

test("without a remembered Space or after leaving it, the first one applies", () => {
  assert.equal(startSpace(SPACES, null)?.id, "s1");
  assert.equal(startSpace(SPACES, "nicht-mehr-mitglied")?.id, "s1");
});

test("a deleted Space is not a target, even if it was the last one", () => {
  assert.equal(startSpace(SPACES, "s3")?.id, "s1");
  assert.equal(startSpace([space("s3", "gamma", { purgeAt: "2030-01-01T00:00:00Z" })], "s3"), null);
});

test("a suspended Space is in use no more than a deleted one", () => {
  const suspended = { ...space("s4", "delta"), suspension: { suspendedAt: "2026-12-30T00:00:00Z" } };
  assert.equal(isInUse(SPACES[0]), true);
  // A server of the previous release does not send the suspension.
  assert.equal(isInUse({ deletion: null, suspension: undefined }), true);
  assert.equal(isInUse({ deletion: null, suspension: null }), true);
  assert.equal(isInUse(SPACES[2]), false);
  assert.equal(isInUse(suspended), false);
  assert.equal(shownSpace([suspended], "delta"), null);
  assert.equal(startSpace([suspended, ...SPACES], "s4")?.id, "s1");
});

test("whoever is only in suspended Spaces gets to one, which says why; not to a deleted one", () => {
  const suspension = { suspendedAt: "2026-12-30T00:00:00Z" };
  const suspended = { ...space("s4", "delta"), suspension };
  const both = { ...SPACES[2], suspension };
  assert.equal(startSpace([SPACES[2], suspended], null)?.id, "s4");
  assert.equal(startSpace([both], null), null);
});

test("without a Space there is no target", () => {
  assert.equal(startSpace([], "s1"), null);
});

test("the response of an action replaces the Space in the list, a new one goes at the end", () => {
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
  assert.equal(SPACES[1].name, undefined, "the old state stays untouched");
});

test("a Space that was left drops out of the list", () => {
  assert.deepEqual(
    withoutSpace({ items: SPACES }, "s1").items.map((entry) => entry.id),
    ["s2", "s3"],
  );
  assert.deepEqual(withoutSpace({ items: SPACES }, "fremd").items, SPACES);
});

test("deleting and restoring change only the affected Space", () => {
  const deletion = { deletedAt: "2030-01-01T00:00:00Z", purgeAt: "2030-01-31T00:00:00Z" };
  const deleted = withSpaceChange({ items: SPACES }, "s1", (entry) => ({ ...entry, deletion }));
  assert.equal(startSpace(deleted.items, "s1")?.id, "s2");
  assert.equal(deleted.items[1], SPACES[1]);
  const restored = withSpaceChange(deleted, "s1", (entry) => ({ ...entry, deletion: null }));
  assert.equal(startSpace(restored.items, "s1")?.id, "s1");
});

test("without a loaded list there is nothing to update", () => {
  assert.equal(withSpace(undefined, space("s1", "alpha")), undefined);
  assert.equal(withoutSpace(undefined, "s1"), undefined);
  assert.equal(
    withSpaceChange(undefined, "s1", (entry) => entry),
    undefined,
  );
});

test("the answer of a change keeps the numbers of the Space that only loading it names", () => {
  const usage = { members: 12, guests: 2 };
  const loaded = { ...space("s1", "alpha"), usage };
  const saved = { ...space("s1", "alpha"), name: "Neu" };
  assert.deepEqual(withKnownUsage(loaded, saved), { ...saved, usage });
  // Numbers the answer names itself count; without any before, there are none.
  const counted = { ...saved, usage: { members: 13, guests: 2 } };
  assert.equal(withKnownUsage(loaded, counted), counted);
  assert.equal(withKnownUsage(undefined, saved), saved);
  assert.equal(withKnownUsage(space("s1", "alpha"), saved), saved);
});
