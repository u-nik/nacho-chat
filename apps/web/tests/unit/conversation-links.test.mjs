import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  EMPTY_LINK_DRAFT,
  expectedLinks,
  linkCreate,
  linkDraft,
  linkTitleProblem,
  linkUpdate,
  linkUrlProblem,
  withLink,
} from "../../src/lib/conversation-links.ts";

function link(id, overrides = {}) {
  return {
    id,
    etag: '"1"',
    title: `Title ${id}`,
    url: `https://example.com/${id}`,
    emoji: null,
    createdBy: "m-ada",
    createdAt: "2030-03-05T12:20:00Z",
    ...overrides,
  };
}

const LIST = { items: [link("a"), link("b"), link("c")] };
const ids = (list) => list.items.map((entry) => entry.id).join("");

test("a title has 1 to 80 characters, counted without whitespace at its edges", () => {
  assert.equal(linkTitleProblem(""), "required");
  assert.equal(linkTitleProblem("  \u0085 "), "required");
  assert.equal(linkTitleProblem("Handbook"), null);
  assert.equal(linkTitleProblem(` ${"🧀".repeat(LIMITS.linkTitleLength)} `), null);
  assert.equal(linkTitleProblem("x".repeat(LIMITS.linkTitleLength + 1)), "too_long");
});

test("a link leads to a page with https or http and nowhere else", () => {
  for (const url of [
    "https://example.com",
    "http://intranet/",
    "HTTPS://example.com/a?b=c#part",
    "https://münchen.de",
  ]) {
    assert.equal(linkUrlProblem(url), null, url);
  }
  for (const url of [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,hi",
    "mailto:anna@example.com",
    "ftp://example.com",
    "file:///etc/passwd",
    "https:example.com",
    "https://",
    "https://anna:secret@example.com",
    "https://bank.example@evil.example",
  ]) {
    assert.equal(linkUrlProblem(url), "invalid", url);
  }
  assert.equal(linkUrlProblem("  "), "required");
  assert.equal(linkUrlProblem(`https://example.com/${"x".repeat(LIMITS.linkUrlLength)}`), "too_long");
});

test("an address typed without a scheme is a web address", () => {
  assert.equal(linkUrlProblem("example.com/handbook"), null);
  assert.equal(linkUrlProblem("localhost:3000"), null);
  assert.deepEqual(linkCreate({ ...EMPTY_LINK_DRAFT, title: " Handbook ", url: " example.com/handbook " }), {
    title: "Handbook",
    url: "https://example.com/handbook",
  });
});

test("an emoji goes to the server only where one was chosen, and as empty where it was taken off", () => {
  assert.equal(linkCreate({ title: "Handbook", url: "https://example.com", emoji: "📘" }).emoji, "📘");
  assert.deepEqual(linkUpdate({ emoji: "" }), { emoji: "" });
  assert.deepEqual(linkUpdate({ title: " Wiki " }), { title: "Wiki" });
  assert.deepEqual(linkUpdate({ url: "example.com" }), { url: "https://example.com" });
  assert.deepEqual(linkDraft(link("a")), { title: "Title a", url: "https://example.com/a", emoji: "" });
});

test("a saved link takes its place, a new one goes to the end, and an unknown list stays unknown", () => {
  const changed = withLink(LIST, link("b", { title: "Wiki", etag: '"2"' }));
  assert.equal(ids(changed), "abc");
  assert.equal(changed.items[1].title, "Wiki");
  assert.equal(ids(withLink(LIST, link("d"))), "abcd");
  assert.equal(withLink(undefined, link("d")), undefined);
  assert.equal(withLink(null, link("d")), null);
});

test("a moved link shows at its new place at once, a removed one goes", () => {
  assert.equal(ids(expectedLinks(LIST, { kind: "move", linkId: "a", position: 2 })), "bca");
  assert.equal(ids(expectedLinks(LIST, { kind: "move", linkId: "c", position: 0 })), "cab");
  assert.equal(ids(expectedLinks(LIST, { kind: "move", linkId: "c", position: 1 })), "acb");
  assert.equal(ids(expectedLinks(LIST, { kind: "move", linkId: "x", position: 1 })), "abc");
  assert.equal(ids(expectedLinks(LIST, { kind: "remove", linkId: "b" })), "ac");
});
