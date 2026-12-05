import { expect, type Page } from "@playwright/test";
import { linkIn, mailWithLinkTo } from "./mailbox.ts";
import { unique } from "./unique.ts";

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
  /** Der Name, den die Person beim ersten Login angibt; je Person eindeutig, damit Tests sie in Listen finden. */
  name: string;
}

/** Eine Person, die es noch nicht gibt. */
export function newPerson(): Person {
  const id = unique();
  return { email: `e2e-${id}@example.com`, password: `nacho-e2e-${id}`, name: `E2E ${id}` };
}

/**
 * Registriert die Person so, wie sie es selbst täte: Adresse angeben, Link aus der E-Mail öffnen, Passwort
 * festlegen. Danach ist sie angemeldet und zurück in der Anwendung, die zuerst nach dem Namen fragt.
 */
export async function register(page: Page, person: Person): Promise<void> {
  await page.goto("/auth/register");
  await completeRegistration(page, person);
}

/**
 * Füllt die Registrierung von Keycloak aus, auf der die Seite bereits steht, etwa nach dem Link aus einer
 * Einladung. Mit `prefilled` muss die Adresse der Person dort schon eingetragen sein.
 */
export async function completeRegistration(
  page: Page,
  person: Person,
  { prefilled = false }: { prefilled?: boolean } = {},
): Promise<void> {
  await expect(page.locator("#kc-register-form")).toBeVisible();
  if (prefilled) {
    await expect(page.locator("#email")).toHaveValue(person.email);
  } else {
    await page.locator("#email").fill(person.email);
  }
  // Das Captcha rechnet im Browser, sobald die Seite steht; das Feld mit der Lösung legt das Widget erst
  // danach an. Ohne Lösung weist Keycloak die Registrierung ab.
  await expect(page.locator('#kc-register-form input[name="altcha"]')).toHaveValue(/.+/, { timeout: 30_000 });
  await page.locator("#kc-register-form input[type=submit]").click();
  await expect(page).toHaveURL(/execution=VERIFY_EMAIL/);

  // Im Postfach kann schon eine andere E-Mail an die Adresse liegen, etwa die Einladung.
  const prefix = `${AUTH_ORIGIN}/`;
  const mail = await mailWithLinkTo(person.email, prefix);
  await page.goto(linkIn(mail, prefix));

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

/**
 * Meldet die Person bei Keycloak ab, an Nacho vorbei: so, wie es die Kontoverwaltung von Keycloak tut oder
 * ein Admin. Keycloak fragt nach und zeigt danach seine eigene Seite.
 */
export async function signOutAtKeycloak(page: Page): Promise<void> {
  await page.goto(`${AUTH_ORIGIN}/realms/${REALM}/protocol/openid-connect/logout`);
  await page.locator("#kc-logout").click();
  await expect(page.locator("#kc-logout")).toBeHidden();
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
