import { mayRedirectToLogin } from "./login-redirect.ts";
import { clearSession, readSessionNumber, writeSessionNumber } from "./storage.ts";

// Routen der Rolle api, keine Routen des Clients: Sie leiten zu Keycloak weiter und setzen das Cookie.
const LOGIN_PATH = "/auth/login";
const REGISTER_PATH = "/auth/register";

// Gründe, mit denen api auf /login-failed weiterleitet (apps/server/internal/auth/handlers.go).
const SERVER_REASONS = ["expired", "denied", "unverified", "unavailable", "deleted"] as const;
// Setzt nur der Client: Die Anmeldung lief durch, und trotzdem kommt hier keine Session an.
const CLIENT_REASONS = ["incomplete"] as const;
export const LOGIN_FAILED_REASONS = [...SERVER_REASONS, ...CLIENT_REASONS] as const;
export type LoginFailedReason = (typeof LOGIN_FAILED_REASONS)[number];

export function loginHref(returnTo: string, intent: "login" | "register" = "login"): string {
  const path = intent === "register" ? REGISTER_PATH : LOGIN_PATH;
  return `${path}?${new URLSearchParams({ returnTo })}`;
}

// Liefert false, wenn die Weiterleitung eben erst geschah: Der Aufrufer zeigt dann einen Fehler statt einer Schleife.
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
