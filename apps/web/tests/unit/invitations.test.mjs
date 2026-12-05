import assert from "node:assert/strict";
import test from "node:test";
import { INVITATION_TOKEN_LENGTH } from "../../src/constants/limits.ts";
import { isInvitationToken } from "../../src/lib/invitations.ts";

test("ein Token aus URL-sicheren Zeichen in voller Länge gilt", () => {
  assert.equal(isInvitationToken("A".repeat(INVITATION_TOKEN_LENGTH)), true);
  assert.equal(isInvitationToken(`aZ09_-${"x".repeat(INVITATION_TOKEN_LENGTH - 6)}`), true);
});

test("ein abgeschnittener, verlängerter oder verfälschter Link gilt nicht", () => {
  assert.equal(isInvitationToken(""), false);
  assert.equal(isInvitationToken("A".repeat(INVITATION_TOKEN_LENGTH - 1)), false);
  assert.equal(isInvitationToken("A".repeat(INVITATION_TOKEN_LENGTH + 1)), false);
  assert.equal(isInvitationToken(`${"A".repeat(INVITATION_TOKEN_LENGTH - 1)}/`), false);
  assert.equal(isInvitationToken(`${"A".repeat(INVITATION_TOKEN_LENGTH - 1)}\n`), false);
  assert.equal(isInvitationToken(`${"A".repeat(INVITATION_TOKEN_LENGTH - 1)}.`), false);
});
