import assert from "node:assert/strict";
import test from "node:test";
import { canPost, canPostAs, canReply, hasComposer, namedPosters } from "../../src/lib/posting.ts";
import { allowed, standing } from "./support/standing.mjs";

const channel = (membership, archivedAt = null) => ({ membership, archivedAt });
const EVERYBODY = channel({ canPost: true, canReply: true });
const REPLIES = channel({ canPost: false, canReply: true });
const READS = channel({ canPost: false, canReply: false });

test("the server says for each reader whether they may post and reply", () => {
  assert.deepEqual([canPost(EVERYBODY), canReply(EVERYBODY)], [true, true]);
  assert.deepEqual([canPost(REPLIES), canReply(REPLIES)], [false, true]);
  assert.deepEqual([canPost(READS), canReply(READS)], [false, false]);
  // Whoever may post always replies.
  assert.equal(canReply(channel({ canPost: true, canReply: false })), true);
});

test("a server of the previous release restricts nothing, and outside a conversation the permissions decide", () => {
  assert.deepEqual([canPost(channel({})), canReply(channel({}))], [true, true]);
  assert.deepEqual([canPost(channel(null)), canReply(channel(null))], [true, true]);
});

test("in a channel the person looks at from outside, only their permissions let them post where not everybody may", () => {
  const open = { membership: null, postingRestricted: false };
  const restricted = { membership: null, postingRestricted: true };
  assert.deepEqual(
    ["owner", "admin", "member"].map((role) => [
      canPostAs(standing(role), open),
      canPostAs(standing(role), restricted),
    ]),
    [
      [true, true],
      [true, true],
      [true, false],
    ],
  );
  assert.equal(canPostAs(allowed(["channels.manage"]), restricted), true);
  assert.equal(canPostAs(allowed(["channels.create"]), restricted), false);
  // A server of the previous release restricts nothing.
  assert.equal(canPostAs(standing("member"), { membership: null }), true);
  // Inside, the server has said it already.
  assert.equal(canPostAs(standing("member"), { membership: { canPost: true }, postingRestricted: true }), true);
  assert.equal(canPostAs(standing("member"), { membership: { canPost: false }, postingRestricted: true }), false);
});

test("a conversation and its threads have a composer of their own, each for whoever may write there", () => {
  assert.deepEqual([hasComposer(EVERYBODY, false), hasComposer(EVERYBODY, true)], [true, true]);
  assert.deepEqual([hasComposer(REPLIES, false), hasComposer(REPLIES, true)], [false, true]);
  assert.deepEqual([hasComposer(READS, false), hasComposer(READS, true)], [false, false]);
  const archived = channel({ canPost: true, canReply: true }, "2026-12-01T10:00:00Z");
  assert.deepEqual([hasComposer(archived, false), hasComposer(archived, true)], [false, false]);
  // A public channel the person is only viewing.
  assert.equal(hasComposer(channel(null), false), false);
  // No longer in the own list: deleted, left or removed.
  assert.equal(hasComposer(undefined, false), false);
});

test("the line names the first five who may post and are active, and says whether there are others", () => {
  const people = (names, status = "active") => names.map((name) => ({ member: { id: name, name, status } }));
  assert.deepEqual(namedPosters(people(["Ada", "Ben"]), false), { names: ["Ada", "Ben"], more: false });
  const five = ["Ada", "Ben", "Cy", "Dan", "Eve"];
  assert.deepEqual(namedPosters(people(five), false), { names: five, more: false });
  assert.deepEqual(namedPosters(people([...five, "Fay"]), false), { names: five, more: true });
  // There are pages that are not loaded.
  assert.deepEqual(namedPosters(people(["Ada"]), true), { names: ["Ada"], more: true });
  assert.deepEqual(namedPosters([...people(["Gone"], "deactivated"), ...people(["Ada"])], false), {
    names: ["Ada"],
    more: false,
  });
  assert.deepEqual(namedPosters([], false), { names: [], more: false });
});
