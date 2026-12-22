import { mayRedirectToLogin } from "./login-redirect.ts";
import { localReturnTo } from "./sign-in.ts";
import { clearSession, readSessionNumber, writeSessionNumber } from "./storage.ts";

// Routes of the api role, not routes of the client: they redirect to Keycloak and set the cookie.
const LOGIN_PATH = "/auth/login";
const REGISTER_PATH = "/auth/register";

// Reasons with which api redirects to /login-failed (apps/server/internal/auth/handlers.go).
const SERVER_REASONS = [
  "expired",
  "denied",
  "unverified",
  "unavailable",
  "deleted",
  "closed",
  "taken",
  "no_address",
] as const;
// Set only by the client: sign-in went through, and still no session arrives here.
const CLIENT_REASONS = ["incomplete"] as const;
export const LOGIN_FAILED_REASONS = [...SERVER_REASONS, ...CLIENT_REASONS] as const;
export type LoginFailedReason = (typeof LOGIN_FAILED_REASONS)[number];

// The sign-in at a provider of the built-in sign-in (apps/server/internal/auth/provider_handlers.go).
export function providerLoginHref(provider: string, returnTo: string | undefined): string {
  const path = `${LOGIN_PATH}/${encodeURIComponent(provider)}`;
  return returnTo === undefined || returnTo === "/" ? path : `${path}?${new URLSearchParams({ returnTo })}`;
}

export function loginHref(returnTo: string, intent: "login" | "register" = "login"): string {
  const path = intent === "register" ? REGISTER_PATH : LOGIN_PATH;
  return `${path}?${new URLSearchParams({ returnTo })}`;
}

// Returns false if the redirect happened just now: the caller then shows an error instead of a loop.
export function redirectToLogin(returnTo: string): boolean {
  const now = Date.now();
  if (!mayRedirectToLogin(readSessionNumber("login-redirect-at"), now)) {
    return false;
  }
  writeSessionNumber("login-redirect-at", now);
  window.location.assign(loginHref(returnTo));
  return true;
}

// Leads into the application once the built-in sign-in has set the session cookie (docs/specification.md 5.3): a page
// load of its own, so that the start of the application finds the session. Only to a page of this application.
export function enterApplication(returnTo: string | undefined): void {
  window.location.assign(localReturnTo(returnTo) ?? "/");
}

export function loginSucceeded(): void {
  clearSession("login-redirect-at");
}
