// Erzeugt von scripts/api-error-codes.mjs aus ../server/openapi/openapi.yaml. Nicht von Hand ändern.
export const ERROR_CODES = [
  "forbidden",
  "internal",
  "invalid_request",
  "invitation_gone",
  "invitation_not_for_you",
  "last_owner",
  "limit_reached",
  "member_deactivated",
  "name_required",
  "not_found",
  "origin_rejected",
  "precondition_failed",
  "precondition_required",
  "slug_taken",
  "unauthenticated",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
