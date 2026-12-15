import type { components } from "../lib/api/schema.ts";

export type Scope = components["schemas"]["Scope"];

// The scopes a token can be given, in the order of the API description, as the form offers them (3.22).
export const SCOPES = [
  "spaces:read",
  "members:read",
  "conversations:read",
  "conversations:write",
  "messages:read",
  "messages:write",
  "reactions:write",
  "pins:write",
  "files:read",
  "files:write",
] as const satisfies readonly Scope[];

// What a new token starts with: a bot that posts into its channels.
export const DEFAULT_SCOPES: readonly Scope[] = ["messages:write"];

// How long a new token counts, in days; `null` for no expiry.
export const TOKEN_LIFETIMES = [null, 30, 90, 365] as const;

export type TokenLifetime = (typeof TOKEN_LIFETIMES)[number];

export const DEFAULT_TOKEN_LIFETIME: TokenLifetime = 90;
