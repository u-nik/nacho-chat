// Erzeugt von scripts/api-error-codes.mjs aus ../server/openapi/openapi.yaml. Nicht von Hand ändern.
export const ERROR_CODES = [
  "channel_name_taken",
  "conversation_archived",
  "default_channel",
  "file_not_released",
  "forbidden",
  "internal",
  "invalid_request",
  "invitation_gone",
  "invitation_not_for_you",
  "last_owner",
  "limit_reached",
  "main_channel",
  "member_deactivated",
  "name_required",
  "not_found",
  "origin_rejected",
  "precondition_failed",
  "precondition_required",
  "rate_limited",
  "slug_taken",
  "unauthenticated",
  "unknown_command",
  "upload_incomplete",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
