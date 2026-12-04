// Erzeugt von scripts/api-error-codes.mjs aus ../server/openapi/openapi.yaml. Nicht von Hand ändern.
export const ERROR_CODES = [
  "internal",
  "invalid_request",
  "not_found",
  "origin_rejected",
  "unauthenticated",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
