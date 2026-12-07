import { INVITATION_TOKEN_LENGTH } from "../constants/limits.ts";

const TOKEN_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${INVITATION_TOKEN_LENGTH}}$`);

// A truncated or corrupted link is not sent to the API in the first place.
export function isInvitationToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}
