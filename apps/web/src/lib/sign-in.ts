import { LINK_SECRET_LENGTH, NOT_PAGES, PASSWORD_MAX_BYTES, PASSWORD_MIN_LENGTH } from "../constants/sign-in.ts";
import type { SecondFactor } from "../types/index.ts";
import { ApiError, type FieldErrorCode, fieldErrorCode } from "./api/errors.ts";
import { lengthOf, trimSpace } from "./text.ts";

// The pure rules of the built-in sign-in's pages (docs/specification.md 5.3).

export type PasswordProblem = "required" | "too_short" | "too_long" | "not_allowed";

// What the server would refuse about a new password, or null; never stricter than the server (CheckPassword): the
// length in code points, without the spaces around it, and in bytes, and not the address itself in any case.
export function passwordProblem(password: string, email: string): PasswordProblem | null {
  if (password === "") {
    return "required";
  }
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) {
    return "too_long";
  }
  if (lengthOf(trimSpace(password)) < PASSWORD_MIN_LENGTH) {
    return "too_short";
  }
  if (email !== "" && password.trim().toLowerCase() === email.trim().toLowerCase()) {
    return "not_allowed";
  }
  return null;
}

// What the server alone refuses about a new password: it is on the list of common ones, or follows a simple pattern.
const SERVER_PASSWORD_PROBLEMS = ["too_common", "too_simple"] as const;
export type PasswordErrorCode = FieldErrorCode | (typeof SERVER_PASSWORD_PROBLEMS)[number];

// The server's error for the field of a new password, or null.
export function passwordErrorCode(error: unknown, field: string): PasswordErrorCode | null {
  const refused = error instanceof ApiError ? error.fields.find((entry) => entry.field === field)?.code : undefined;
  return SERVER_PASSWORD_PROBLEMS.find((code) => code === refused) ?? fieldErrorCode(error, field);
}

const SECRET = new RegExp(`^[A-Za-z0-9_-]{${LINK_SECRET_LENGTH}}$`);

// The secret of a link from an email, from the fragment of the page's address (with or without its "#"), or null if
// the fragment holds none.
export function linkSecret(fragment: string): string | null {
  const value = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  return SECRET.test(value) ? value : null;
}

// A return address that leads to a page of this application, or undefined: as the server checks it
// (apps/server/internal/urls, LocalPath), a path that starts with one slash, without a backslash, and none of the
// paths that are no page.
export function localReturnTo(value: string | undefined): string | undefined {
  if (value === undefined || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return undefined;
  }
  let resolved: URL;
  try {
    resolved = new URL(value, "https://nacho.invalid");
  } catch {
    return undefined;
  }
  if (resolved.origin !== "https://nacho.invalid") {
    return undefined;
  }
  const path = `${resolved.pathname.replace(/\/+$/, "")}/`;
  return NOT_PAGES.some((prefix) => path.startsWith(prefix)) ? undefined : value;
}

// What a sign-in at a provider came to when it did not sign in (apps/server/internal/auth/provider_handlers.go).
export const PROVIDER_LINKINGS = ["account", "confirm"] as const;
export type ProviderLinking = (typeof PROVIDER_LINKINGS)[number];

// The name of a provider of the installation, or its ID where it has none any more.
export function providerName(providers: readonly { id: string; name: string }[], id: string): string {
  return providers.find((provider) => provider.id === id)?.name ?? id;
}

// Which second factors the pages of the second step offer beside a recovery code; without the value, only one-time
// codes.
export const STEP_FACTORS = ["passkey", "both"] as const;
export type StepFactors = (typeof STEP_FACTORS)[number];

export interface SecondStep {
  page: "code" | "passkey";
  factors: StepFactors | undefined;
}

// The page of the second step: the passkey first where the account has one and this browser can use it. Otherwise the
// page for the code, which takes a recovery code of an account without one-time codes. `factors` is missing from the
// answer of a server that knows no passkeys.
export function secondStep(factors: readonly SecondFactor[] | undefined, passkeysWork: boolean): SecondStep {
  if (factors === undefined || !factors.includes("passkey")) {
    return { page: "code", factors: undefined };
  }
  return {
    page: passkeysWork ? "passkey" : "code",
    factors: factors.includes("one_time_code") ? "both" : "passkey",
  };
}
