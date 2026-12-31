import assert from "node:assert/strict";
import test from "node:test";
import { blockOf, canForward, leavesPrivatePlace, said, withoutText } from "../../src/lib/forwarding.ts";

const ADA = { id: "m-ada", kind: "person", name: "Ada", avatarUrl: null, status: "active", guest: false };
const BEN = { id: "m-ben", kind: "person", name: "Ben", avatarUrl: null, status: "active", guest: false };

function message(overrides = {}) {
  return {
    id: "n1",
    author: ADA,
    kind: "text",
    body: "Hallo",
    mentions: [],
    groupMentions: [],
    customEmoji: [],
    attachments: [],
    deletedAt: null,
    createdAt: "2030-03-05T12:00:00Z",
    forwarded: null,
    ...overrides,
  };
}

function copy(overrides = {}) {
  return {
    author: BEN,
    authorName: "Ben",
    kind: "text",
    body: "Original",
    mentions: [ADA],
    groupMentions: [],
    customEmoji: [],
    attachments: [],
    withheld: [],
    createdAt: "2030-03-01T12:00:00Z",
    place: "channel",
    originalDeleted: false,
    ...overrides,
  };
}

const file = (name, status) => ({ id: `f-${name}`, name, status });

test("a message says its comment, and without one what it forwards", () => {
  const plain = message();
  assert.equal(said(plain), plain);
  const spoken = message({ body: "Lies das", forwarded: copy() });
  assert.equal(said(spoken), spoken);
  const silent = said(message({ body: "", forwarded: copy({ kind: "action", attachments: [file("a", "released")] }) }));
  assert.equal(silent.body, "Original");
  assert.equal(silent.kind, "action");
  assert.deepEqual(silent.mentions, [ADA]);
  assert.equal(silent.attachments.length, 1);
  // A server of the previous release does not send the field.
  assert.equal(said(message({ body: "", forwarded: undefined })).body, "");
});

test("without text a message shows its call, that it deletes itself, its files, or that it forwards something", () => {
  const texts = {
    call: { entry: "Call", shared: { running: "Screen sharing" } },
    files: { count: ({ count }) => `${count} files` },
    forward: { message: "Forwarded" },
    selfDeleting: { message: "Deletes itself" },
  };
  const selfDeleting = { readableSeconds: 600, endsAt: "2030-03-12T12:00:00Z" };
  assert.equal(withoutText(message({ body: "", attachments: [file("a"), file("b")] }), texts), "2 files");
  assert.equal(withoutText(message({ body: "" }), texts), "Forwarded");
  assert.equal(withoutText(message({ body: "", selfDeleting }), texts), "Deletes itself");
  assert.equal(withoutText(message({ body: "", kind: "call", call: { startedWith: "voice" } }), texts), "Call");
  assert.equal(withoutText(message({ body: "", kind: "call", call: null }), texts), "Call");
  const screen = message({ body: "", kind: "call", call: { startedWith: "screen" } });
  assert.equal(withoutText(said(screen), texts), "Screen sharing");
  // Nothing of it can go anywhere else.
  assert.equal(canForward(message({ body: "", selfDeleting })), false);
});

test("a message with text or files can be forwarded, a deleted one and a call cannot", () => {
  assert.equal(canForward(message()), true);
  assert.equal(canForward(message({ body: "", attachments: [file("a", "scanning")] })), true);
  assert.equal(canForward(message({ deletedAt: "2030-03-05T13:00:00Z" })), false);
  assert.equal(canForward(message({ kind: "call" })), false);
  assert.equal(canForward(message({ body: "" })), false);
});

test("a message that forwards another one can be forwarded as long as something is left of it", () => {
  assert.equal(canForward(message({ body: "", forwarded: copy() })), true);
  assert.equal(
    canForward(message({ body: "", forwarded: copy({ body: "", attachments: [file("a", "uploading")] }) })),
    true,
  );
  const named = copy({ body: "", withheld: [{ name: "a", reason: "blocked" }] });
  assert.equal(canForward(message({ body: "", forwarded: named })), true);
  const gone = copy({ body: "", place: null, originalDeleted: true });
  assert.equal(canForward(message({ body: "", forwarded: gone })), false);
  // Its comment stands on its own.
  assert.equal(canForward(message({ body: "Lies das", forwarded: gone })), true);
});

test("the block has the author, the time and the cleared files, and names the others", () => {
  const files = [file("a", "released"), file("b", "scanning"), file("c", "blocked"), file("d", "uploading")];
  const block = blockOf(message({ attachments: files }));
  assert.equal(block.author, ADA);
  assert.equal(block.authorName, "Ada");
  assert.equal(block.createdAt, "2030-03-05T12:00:00Z");
  assert.deepEqual(block.attachments, [files[0]]);
  assert.deepEqual(block.withheld, [
    { name: "b", reason: "scanning" },
    { name: "c", reason: "blocked" },
    { name: "d", reason: "scanning" },
  ]);
});

test("without a comment the original is passed on with its author, with one the comment alone", () => {
  const forwarded = copy();
  assert.equal(blockOf(message({ body: "", forwarded })), forwarded);
  const block = blockOf(message({ body: "Lies das", forwarded }));
  assert.equal(block.body, "Lies das");
  assert.equal(block.author, ADA);
});

test("what is in a private place, or comes from one, asks for the warning", () => {
  const open = { id: "c-open", kind: "public" };
  const closed = (kind) => ({ id: "c-closed", kind });
  const target = { id: "c-target" };
  const warned = (forwarded, from, to = target, origin = null) => leavesPrivatePlace(forwarded, from, to, origin);
  const plain = message();
  assert.equal(warned(plain, open, target), false);
  for (const kind of ["private", "dm", "group"]) {
    assert.equal(warned(plain, closed(kind), target), true, kind);
    // Where it is, everybody can read it already.
    assert.equal(warned(plain, closed(kind), { id: "c-closed" }), false, kind);
  }
  // What is passed on is as private as where it comes from, not as where it was found.
  const silent = (place) => message({ body: "", forwarded: copy({ place }) });
  assert.equal(warned(silent("private"), open, target), true);
  assert.equal(warned(silent("channel"), closed("dm"), target), false);
  assert.equal(warned(silent(null), open, target), true);
  // From another Space, nothing is known but where it was found.
  assert.equal(warned(silent("other_space"), open, target), false);
  assert.equal(warned(silent("other_space"), closed("private"), target), true);
  // A comment belongs to the conversation it was written in.
  const commented = message({ body: "Lies das", forwarded: copy({ place: "private" }) });
  assert.equal(warned(commented, open, target), false);
  // Back to where it comes from, it reaches nobody new; a comment on it does.
  const origin = { conversationId: "c-target", messageId: "n0", permalink: "" };
  assert.equal(warned(silent("private"), open, target, origin), false);
  assert.equal(warned(commented, closed("dm"), target, origin), true);
  // Not known yet: the warning is there until it is.
  assert.equal(warned(silent("private"), open, target, undefined), true);
});
