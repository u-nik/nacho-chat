import { mayRedirectToLogin } from "./login-redirect.ts";
import { clearSession, readSessionNumber, writeSessionNumber } from "./storage.ts";

// Routes of the api role, not routes of the client: they redirect to Keycloak and set the cookie.
const LOGIN_PATH = "/auth/login";
const REGISTER_PATH = "/auth/register";

// Reasons with which api redirects to /login-failed (apps/server/internal/auth/handlers.go).
const SERVER_REASONS = ["expired", "denied", "unverified", "unavailable", "deleted"] as const;
// Set only by the client: sign-in went through, and still no session arrives here.
const CLIENT_REASONS = ["incomplete"] as const;
export const LOGIN_FAILED_REASONS = [...SERVER_REASONS, ...CLIENT_REASONS] as const;
export type LoginFailedReason = (typeof LOGIN_FAILED_REASONS)[number];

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

export function loginSucceeded(): void {
  clearSession("login-redirect-at");
}
