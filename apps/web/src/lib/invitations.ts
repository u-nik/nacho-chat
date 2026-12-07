import { INVITATION_TOKEN_LENGTH } from "../constants/limits.ts";

const TOKEN_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${INVITATION_TOKEN_LENGTH}}$`);

// Ein abgeschnittener oder verfälschter Link wird nicht erst an die API geschickt.
export function isInvitationToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}
