import { expect, test } from "@playwright/test";
import { expectShell, signOut, signUp } from "./support/app.ts";
import {
  expectSignedOutAtKeycloak,
  expectSignInPage,
  newPerson,
  signIn,
  signOutAtKeycloak,
} from "./support/keycloak.ts";

test("Registrierung mit bestätigter E-Mail-Adresse führt in die Anwendung", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);

  // Die Session hängt am Cookie, nicht an der Seite.
  await page.reload();
  await expectShell(page, person);
});

test("ohne Session führt die Anwendung zur Anmeldung", async ({ page }) => {
  await page.goto("/");
  await expectSignInPage(page);
});

test("Abmelden beendet die Session in jedem Tab und bei Keycloak", async ({ context, page }) => {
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

test("meldet Keycloak die Person ab, endet die Session auch in Nacho", async ({ context, page }) => {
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

test("eine Antwort von Keycloak ohne begonnene Anmeldung zeigt die Fehlerseite", async ({ page }) => {
  await page.goto("/auth/callback?state=unbekannt&code=unbekannt");

  await expect(page.getByTestId("login-failed")).toBeVisible();
  await expect(page.getByTestId("login-failed-reason")).toHaveAttribute("data-reason", "expired");
});

test("solange der Account lädt, steht ein Ladezustand statt einer leeren Seite", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/account", async (route) => {
    await held;
    await route.continue();
  });

  await page.goto("/");
  await expect(page.getByTestId("pending")).toBeVisible();

  release();
  await expectSignInPage(page);
});

test("ein Link wird vorgeladen, ohne dass der Mauszeiger darüber zur Anmeldung führt", async ({ page }) => {
  await page.goto("/gibt-es-nicht");
  await expect(page.getByTestId("not-found")).toBeVisible();

  const preloaded = page.waitForResponse("**/api/v1/account");
  await page.getByTestId("not-found-home").hover();
  expect((await preloaded).status()).toBe(401);
  // Eine Weiterleitung zur Anmeldung wäre jetzt unterwegs.
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("not-found")).toBeVisible();
});

test("scheitert das Abmelden, nennt das Konto-Menü den Fehler und seine Referenz", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await page.route("**/api/v1/session", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      headers: { "X-Request-Id": "e2e-reference" },
      body: JSON.stringify({ code: "internal", error: "internal error", requestId: "e2e-reference", fields: [] }),
    }),
  );

  await page.getByTestId("account-menu").click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("sign-out-error")).toContainText("e2e-reference");
  // Die Session besteht weiter, und der Versuch lässt sich wiederholen.
  await expect(page.getByTestId("sign-out")).toBeEnabled();
});
