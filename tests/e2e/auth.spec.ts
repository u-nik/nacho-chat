import { apiError, expectShell, signOut, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import {
  expectSignedOutAtKeycloak,
  expectSignInPage,
  expectSignInRefused,
  newPerson,
  signIn,
  signOutAtKeycloak,
} from "./support/keycloak.ts";
import { adminAccess, realmEvents, signInErrors } from "./support/keycloak-admin.ts";

test("Registrierung mit bestätigter E-Mail-Adresse führt in die Anwendung", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);

  // Die Session hängt am Cookie, nicht an der Seite.
  await page.reload();
  await expectShell(page, person);
});

test("ohne Session führt die Anwendung zur Anmeldung", async ({ page, guard }) => {
  guard.allowSignedOut();
  await page.goto("/");
  await expectSignInPage(page);
});

test("Abmelden beendet die Session in jedem Tab und bei Keycloak", async ({ context, page, guard }) => {
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);

  const secondTab = await context.newPage();
  await secondTab.goto("/");
  await expectShell(secondTab, person);

  await signOut(page);
  // Der zweite Tab erfährt es über seine Echtzeit-Verbindung, ohne dass dort jemand etwas tut.
  await expect(secondTab.getByTestId("signed-out")).toBeVisible();

  // Auch Keycloak beendet die Sitzung: Die nächste Anmeldung fragt wieder nach dem Passwort.
  await expectSignedOutAtKeycloak(secondTab);
  await secondTab.getByTestId("sign-in").click();
  await expectSignInPage(secondTab);
  await signIn(secondTab, person);
  // Der Name ist angegeben; die Frage danach kommt nicht noch einmal.
  await expectShell(secondTab, person);
});

test("meldet Keycloak die Person ab, endet die Session auch in Nacho", async ({ context, page, guard }) => {
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);

  // Die Abmeldung geschieht bei Keycloak, in einem anderen Tab; Nacho erfährt sie über den Rückkanal.
  const keycloakTab = await context.newPage();
  await signOutAtKeycloak(keycloakTab);

  await expect(page.getByTestId("signed-out")).toBeVisible();
  // Die Session ist beendet, nicht nur die Anzeige: Ein neuer Aufruf führt zur Anmeldung.
  await keycloakTab.goto("/");
  await expectSignInPage(keycloakTab);
});

test("eine gescheiterte Anmeldung speichert Keycloak in seinen Ereignissen, nicht in seinem Log", async ({
  page,
  newSession,
  guard,
}) => {
  test.skip(!adminAccess, "ohne Zugang zur Admin-API von Keycloak");
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);

  const other = await newSession();
  await other.goto("/");
  await expectSignInPage(other);
  await signIn(other, { ...person, password: `${person.password}-falsch` });
  await expectSignInRefused(other);

  // 30 Tage in der Datenbank von Keycloak (docs/spezifikation.md 5.3), aber ohne Listener: jboss-logging
  // schriebe das Ereignis mit E-Mail- und IP-Adresse ins Log (4.3).
  const events = await realmEvents();
  expect(events.eventsEnabled).toBe(true);
  expect(events.eventsListeners).toEqual([]);
  await expect.poll(() => signInErrors(person)).toEqual(["invalid_user_credentials"]);
});

test("eine Antwort von Keycloak ohne begonnene Anmeldung zeigt die Fehlerseite", async ({ page }) => {
  await page.goto("/auth/callback?state=unbekannt&code=unbekannt");

  await expect(page.getByTestId("login-failed")).toBeVisible();
  await expect(page.getByTestId("login-failed-reason")).toHaveAttribute("data-reason", "expired");
});

test("solange der Account lädt, steht ein Ladezustand statt einer leeren Seite", async ({ page, guard }) => {
  guard.allowSignedOut();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Der eine Aufruf beim Start bringt den Account mit.
  await page.route(
    (url) => url.pathname === "/api/v1/bootstrap",
    async (route) => {
      await held;
      await route.continue();
    },
  );

  await page.goto("/");
  await expect(page.getByTestId("pending")).toBeVisible();

  release();
  await expectSignInPage(page);
});

test("ein Link wird vorgeladen, ohne dass der Mauszeiger darüber zur Anmeldung führt", async ({ page, guard }) => {
  guard.allowSignedOut();
  await page.goto("/gibt-es-nicht");
  await expect(page.getByTestId("not-found")).toBeVisible();

  const preloaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/bootstrap");
  await page.getByTestId("not-found-home").hover();
  expect((await preloaded).status()).toBe(401);
  // Eine Weiterleitung zur Anmeldung wäre jetzt unterwegs.
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("not-found")).toBeVisible();
});

test("scheitert das Abmelden, nennt das Konto-Menü den Fehler und seine Referenz", async ({ page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  guard.allowStatus(500, "/api/v1/session");
  await page.route("**/api/v1/session", (route) => route.fulfill(apiError(500, "internal")));

  await page.getByTestId("account-menu").click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("sign-out-error")).toContainText("e2e-internal");
  // Die Session besteht weiter, und der Versuch lässt sich wiederholen.
  await expect(page.getByTestId("sign-out")).toBeEnabled();
});
