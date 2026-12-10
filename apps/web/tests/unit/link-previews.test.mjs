import assert from "node:assert/strict";
import test from "node:test";
import { previewName, shownPreviews } from "../../src/lib/link-previews.ts";

const PREVIEW = {
  position: 0,
  url: "https://example.com/article",
  host: "example.com",
  title: "An article",
  description: "What it is about",
  siteName: "Example",
  image: null,
};

const MESSAGE = { id: "m1", body: "https://example.com/article", deletedAt: null, previews: [PREVIEW] };

test("a message shows the previews the server sent", () => {
  assert.deepEqual(shownPreviews(MESSAGE), [PREVIEW]);
});

test("a pod of the previous release leaves the field out: no preview, no error", () => {
  const { previews: _, ...older } = MESSAGE;
  assert.deepEqual(shownPreviews(older), []);
});

test("a deleted message shows no preview, even if an old copy still carries one", () => {
  assert.deepEqual(shownPreviews({ ...MESSAGE, deletedAt: "2026-12-10T10:00:00Z" }), []);
});

test("a preview is named by its title, else its site, else its host", () => {
  assert.equal(previewName(PREVIEW), "An article");
  assert.equal(previewName({ ...PREVIEW, title: "" }), "Example");
  assert.equal(previewName({ ...PREVIEW, title: "", siteName: "" }), "example.com");
});
