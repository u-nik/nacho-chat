import assert from "node:assert/strict";
import { test } from "node:test";
import { hasVersions, isRestorable } from "../../src/lib/message-versions.ts";

const message = {
  author: { id: "ada" },
  body: "now",
  editedAt: "2026-05-04T10:00:00Z",
  deletedAt: null,
  attachments: [],
  forwarded: null,
};
const version = { number: 1, body: "before", via: null, appliedAt: "2026-05-04T09:00:00Z", current: false };

test("only one's own edited message has a history", () => {
  assert.equal(hasVersions(message, "ada"), true);
  assert.equal(hasVersions(message, "bob"), false);
  assert.equal(hasVersions({ ...message, editedAt: null }, "ada"), false);
  assert.equal(hasVersions({ ...message, deletedAt: "2026-05-04T11:00:00Z" }, "ada"), false);
});

test("a text is brought back only if that changes the message", () => {
  assert.equal(isRestorable(message, version), true);
  assert.equal(isRestorable(message, { ...version, current: true }), false);
  assert.equal(isRestorable(message, { ...version, body: "now" }), false);
});

test("a message goes without text only with a file or as a forwarded one", () => {
  const empty = { ...version, body: "" };
  assert.equal(isRestorable(message, empty), false);
  assert.equal(isRestorable({ ...message, attachments: [{}] }, empty), true);
  assert.equal(isRestorable({ ...message, forwarded: {} }, empty), true);
  // A server of the previous release names no forwarded message.
  assert.equal(isRestorable({ ...message, forwarded: undefined }, empty), false);
});
