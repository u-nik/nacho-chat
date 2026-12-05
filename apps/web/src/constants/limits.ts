// Grenzen aus ../server/openapi/openapi.yaml (x-limits und Schemas); tests/unit/limits.test.mjs hält beide gleich.
export const LIMITS = {
  spacesPerAccount: 50,
  spacesCreatedPerDay: 5,
  invitationsPerSpaceAndDay: 200,
  emailInvitationDays: 7,
} as const;

export const NAME_MAX_LENGTH = 80;
export const SLUG_MIN_LENGTH = 2;
export const SLUG_MAX_LENGTH = 63;
export const ICON_MAX_LENGTH = 32;
export const EMAIL_MAX_LENGTH = 255;
export const INVITATION_TOKEN_LENGTH = 43;

export const INVITATION_LINK_DAYS = { min: 1, max: 30, default: 7 } as const;
export const INVITATION_LINK_USES = { min: 1, max: 1000 } as const;

// Steht im Vertrag nur als Text an PUT /spaces/{spaceId}/deletion; die tatsächliche Frist nennt `purgeAt`.
export const SPACE_RESTORE_DAYS = 30;
