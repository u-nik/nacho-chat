import type { Page } from "@playwright/test";
import * as keycloak from "./keycloak.ts";
import * as nacho from "./nacho-sign-in.ts";

// Who signs people in decides which pages the tests fill in (docs/specification.md 5.3): Nacho's own in the local
// cluster and in CI, Keycloak's in the installation with an existing Keycloak (task test:install:keycloak, which says
// so in NACHO_E2E_SIGN_IN). Specs import the steps from here; what only one of the two has, from its own module.
export const builtInSignIn = process.env.NACHO_E2E_SIGN_IN !== "keycloak";

export { newPerson, type Person } from "./keycloak.ts";

/** Registers the person the way they would do it themselves; afterwards they are signed in and asked for the name. */
export function register(page: Page, person: keycloak.Person): Promise<void> {
  return builtInSignIn ? nacho.register(page, person) : keycloak.register(page, person);
}

/** The registration the page is already on, for example after the link of an invitation. */
export function completeRegistration(
  page: Page,
  person: keycloak.Person,
  options: { prefilled?: boolean } = {},
): Promise<void> {
  return builtInSignIn ? nacho.completeRegistration(page, person, options) : keycloak.completeRegistration(page, person, options);
}

/** Fills in the sign-in page the page is on. */
export function signIn(page: Page, person: keycloak.Person): Promise<void> {
  return builtInSignIn ? nacho.signIn(page, person) : keycloak.signIn(page, person);
}

/** Waits until the sign-in page is visible. */
export function expectSignInPage(page: Page): Promise<void> {
  return builtInSignIn ? nacho.expectSignInPage(page) : keycloak.expectSignInPage(page);
}

/** Waits until the sign-in is refused. */
export function expectSignInRefused(page: Page): Promise<void> {
  return builtInSignIn ? nacho.expectSignInRefused(page) : keycloak.expectSignInRefused(page);
}
