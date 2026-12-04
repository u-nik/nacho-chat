import { expect, type Page } from "@playwright/test";
import { latestMailTo, linkIn } from "./mailbox.ts";

// Die Seiten von Keycloak gehören nicht zum Web-Client und tragen keine data-testid. Ihre Formularfelder
// haben feste IDs, die Themes und Erweiterungen voraussetzen; nur darüber greifen die Tests zu, und nur in
// dieser Datei.
const AUTH_ORIGIN = process.env.NACHO_E2E_AUTH_ORIGIN ?? "https://auth.nacho.localhost:8443";
const APP_ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";
// Realm und Client des lokalen Clusters (.infra/values.yaml).
const REALM = "nacho";
const CLIENT_ID = "nacho-web";

export interface Person {
  email: string;
  password: string;
}

let counter = 0;

/** Eine Person, die es noch nicht gibt. */
export function newPerson(): Person {
  counter += 1;
  const unique = `${Date.now().toString(36)}-${process.pid}-${counter}`;
  return { email: `e2e-${unique}@example.com`, password: `nacho-e2e-${unique}` };
}

/**
 * Registriert die Person so, wie sie es selbst täte: Adresse angeben, Link aus der E-Mail öffnen, Passwort
 * festlegen. Danach ist sie angemeldet und zurück in der Anwendung.
 */
export async function register(page: Page, person: Person): Promise<void> {
  await page.goto("/auth/register");
  await page.locator("#email").fill(person.email);
  await page.locator("#kc-register-form input[type=submit]").click();
  await expect(page).toHaveURL(/execution=VERIFY_EMAIL/);

  const mail = await latestMailTo(person.email);
  await page.goto(linkIn(mail, `${AUTH_ORIGIN}/`));

  // Das Passwort gibt es erst nach der Bestätigung: Niemand kann eines für eine fremde Adresse setzen.
  await page.locator("#password-new").fill(person.password);
  await page.locator("#password-confirm").fill(person.password);
  await page.locator("#kc-submit").click();
}

/** Füllt die Anmeldeseite von Keycloak aus, auf der die Seite bereits steht. */
export async function signIn(page: Page, person: Person): Promise<void> {
  await page.locator("#username").fill(person.email);
  await page.locator("#password").fill(person.password);
  await page.locator("#kc-login").click();
}

/** Wartet, bis die Anmeldeseite von Keycloak zu sehen ist. */
export async function expectSignInPage(page: Page): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`^${AUTH_ORIGIN.replaceAll(".", "\\.")}/`));
  await expect(page.locator("#kc-login")).toBeVisible();
}

/**
 * Wartet, bis Keycloak die Sitzung dieses Browsers beendet hat. Nach dem Abmelden erledigt das ein Job,
 * also kurz danach und nicht im selben Augenblick. Gefragt wird mit `prompt=none`: Keycloak zeigt dann
 * keine Seite, sondern antwortet ohne Sitzung mit `login_required`.
 */
export async function expectSignedOutAtKeycloak(page: Page): Promise<void> {
  const probe = new URL(`${AUTH_ORIGIN}/realms/${REALM}/protocol/openid-connect/auth`);
  probe.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: `${APP_ORIGIN}/auth/callback`,
    response_type: "code",
    scope: "openid",
    prompt: "none",
    // Der Client verlangt PKCE; eingelöst wird hier nichts.
    code_challenge: "e2e-probe-e2e-probe-e2e-probe-e2e-probe-e2e",
    code_challenge_method: "S256",
  }).toString();

  await expect
    .poll(
      async () => {
        const response = await page.request.get(probe.toString(), { maxRedirects: 0 });
        const location = response.headers().location;
        return location ? new URL(location).searchParams.get("error") : `HTTP ${response.status()}`;
      },
      { message: "Keycloak hält die Sitzung nach dem Abmelden weiter", timeout: 30_000 },
    )
    .toBe("login_required");
}
