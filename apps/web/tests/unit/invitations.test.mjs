import assert from "node:assert/strict";
import test from "node:test";
import { INVITATION_TOKEN_LENGTH } from "../../src/constants/limits.ts";
import { isInvitationToken } from "../../src/lib/invitations.ts";

test("a full-length token of URL-safe characters is valid", () => {
  assert.equal(isInvitationToken("A".repeat(INVITATION_TOKEN_LENGTH)), true);
  assert.equal(isInvitationToken(`aZ09_-${"x".repeat(INVITATION_TOKEN_LENGTH - 6)}`), true);
});

test("a truncated, extended or tampered link is not valid", () => {
  assert.equal(isInvitationToken(""), false);
  assert.equal(isInvitationToken("A".repeat(INVITATION_TOKEN_LENGTH - 1)), false);
  assert.equal(isInvitationToken("A".repeat(INVITATION_TOKEN_LENGTH + 1)), false);
  assert.equal(isInvitationToken(`${"A".repeat(INVITATION_TOKEN_LENGTH - 1)}/`), false);
  assert.equal(isInvitationToken(`${"A".repeat(INVITATION_TOKEN_LENGTH - 1)}\n`), false);
  assert.equal(isInvitationToken(`${"A".repeat(INVITATION_TOKEN_LENGTH - 1)}.`), false);
});
