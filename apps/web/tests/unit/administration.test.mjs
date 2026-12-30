import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS, NAME_MAX_LENGTH } from "../../src/constants/limits.ts";
import { platformSearch, spaceHolds, suspensionReasonProblem } from "../../src/lib/administration.ts";

const SUSPENSION = { suspendedAt: "2026-12-30T10:00:00Z", reason: "Spam" };
const DELETION = { deletedAt: "2026-12-30T10:00:00Z", purgeAt: "2027-01-29T10:00:00Z", purgeStartedAt: null };

test("a Space is held by a suspension, a deletion or both", () => {
  assert.deepEqual(spaceHolds({ suspension: null, deletion: null }), []);
  assert.deepEqual(spaceHolds({ suspension: SUSPENSION, deletion: null }), ["suspended"]);
  assert.deepEqual(spaceHolds({ suspension: null, deletion: DELETION }), ["deleted"]);
  assert.deepEqual(spaceHolds({ suspension: SUSPENSION, deletion: DELETION }), ["suspended", "deleted"]);
});

test("a deleted Space whose removal has begun says so", () => {
  const removing = { ...DELETION, purgeStartedAt: "2027-01-29T10:05:00Z" };
  assert.deepEqual(spaceHolds({ suspension: null, deletion: removing }), ["removing"]);
});

test("the search goes out without whitespace at its edges, and not at all for what no name can contain", () => {
  assert.equal(platformSearch("  acme  "), "acme");
  assert.equal(platformSearch("   "), "");
  assert.equal(platformSearch("x".repeat(NAME_MAX_LENGTH)), "x".repeat(NAME_MAX_LENGTH));
  assert.equal(platformSearch("x".repeat(NAME_MAX_LENGTH + 1)), null);
});

test("a suspension needs a reason, counted as the server stores it", () => {
  assert.equal(suspensionReasonProblem(""), "required");
  assert.equal(suspensionReasonProblem(" \n \n"), "required");
  assert.equal(suspensionReasonProblem("Spam"), null);
  const longest = "\u{1F6AB}".repeat(LIMITS.suspensionReasonLength);
  assert.equal(suspensionReasonProblem(`${longest}\n  `), null);
  assert.equal(suspensionReasonProblem(`${longest}x`), "too_long");
});
