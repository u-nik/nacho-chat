import { createSpace, expectShell, memberRow, openProfile, openView, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

test("die Sprache im Profil stellt die Oberfläche sofort um", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);

  // Ohne eigene Einstellung gilt die Sprache des Browsers (de-DE aus playwright.config.ts).
  await expect(page.getByRole("document")).toHaveAttribute("lang", "de");
  await expect(page.getByRole("heading", { level: 1, name: "Profil", exact: true })).toBeVisible();
  await expect(page).toHaveTitle("Profil · Nacho");

  await page.getByTestId("profile-locale").selectOption("en");
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();
  await expect(page.getByRole("document")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1, name: "Profile", exact: true })).toBeVisible();
  // Auch der Titel des Fensters folgt der Sprache.
  await expect(page).toHaveTitle("Profile · Nacho");
  await expect(page.getByTestId("profile-unsaved")).toHaveCount(0);

  // Die Einstellung gehört zum Account, nicht zum Browser.
  await page.reload();
  await expectShell(page, person);
  await expect(page.getByRole("document")).toHaveAttribute("lang", "en");
  await expect(page.getByTestId("profile-locale")).toHaveValue("en");
  await expect(page).toHaveTitle("Profile · Nacho");
});

test("ein neuer Name im Profil gilt in den Spaces der Person", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  await openView(page, "members");
  await expect(memberRow(page, person)).toBeVisible();

  await openProfile(page);
  const renamed = { ...person, name: `${person.name} neu` };
  await page.getByTestId("profile-name").fill(renamed.name);
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();

  await page.getByTestId("space-rail-item").click();
  await openView(page, "members");
  await expect(memberRow(page, renamed)).toBeVisible();
  await expect(page).toHaveTitle(`Mitglieder · ${space.name} · Nacho`);
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-name")).toHaveText(renamed.name);
});

test("ein leerer Name steht erst nach dem Speichern als Fehler am Feld", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  let saves = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH") {
      saves += 1;
    }
  });

  await page.getByTestId("profile-name").fill("   ");
  // Die Eingabe ist angekommen; solange niemand speichert, mahnt das Feld nicht.
  await expect(page.getByTestId("profile-unsaved")).toBeVisible();
  await expect(page.getByTestId("profile-name-error")).toHaveCount(0);

  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("profile-name-error")).toHaveAttribute("data-code", "required");
  expect(saves).toBe(0);

  // Gespeichert ist der alte Name.
  await page.reload();
  await expect(page.getByTestId("profile-name")).toHaveValue(person.name);
});

test("zwei Tabs: Das Profil überschreibt die Änderung aus dem anderen Tab nicht", async ({ context, page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  const secondTab = await context.newPage();
  await secondTab.goto("/account");
  await expect(secondTab.getByTestId("profile-name")).toHaveValue(person.name);

  const renamed = `${person.name} aus Tab 1`;
  await page.getByTestId("profile-name").fill(renamed);
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();

  // Der zweite Tab kennt noch den alten Stand und ändert das andere Feld.
  guard.allowStatus(412, "/api/v1/account");
  await secondTab.getByTestId("profile-locale").selectOption("en");
  await secondTab.getByTestId("profile-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await expect(secondTab.getByTestId("toast-profile-saved")).toHaveCount(0);
  // Solange der Konflikt offen ist, lässt sich nicht speichern; die eigene Eingabe steht noch da.
  await expect(secondTab.getByTestId("profile-save")).toBeDisabled();
  await expect(secondTab.getByTestId("profile-locale")).toHaveValue("en");
  await expect(secondTab.getByRole("document")).toHaveAttribute("lang", "de");

  // „Meine Änderungen übernehmen“ legt sie auf den neueren Stand: Der Name aus Tab 1 bleibt.
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(secondTab.getByTestId("profile-name")).toHaveValue(renamed);
  await expect(secondTab.getByTestId("profile-locale")).toHaveValue("en");
  await secondTab.getByTestId("profile-save").click();
  await expect(secondTab.getByTestId("toast-profile-saved")).toBeVisible();

  await page.reload();
  await expect(page.getByTestId("profile-name")).toHaveValue(renamed);
  await expect(page.getByTestId("profile-locale")).toHaveValue("en");
});

test("zwei Tabs: „Neuen Stand laden“ verwirft die eigene Eingabe im Profil", async ({ context, page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  const secondTab = await context.newPage();
  await secondTab.goto("/account");
  await expect(secondTab.getByTestId("profile-name")).toHaveValue(person.name);

  const renamed = `${person.name} aus Tab 1`;
  await page.getByTestId("profile-name").fill(renamed);
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();

  guard.allowStatus(412, "/api/v1/account");
  await secondTab.getByTestId("profile-name").fill(`${person.name} aus Tab 2`);
  await secondTab.getByTestId("profile-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await secondTab.getByTestId("conflict-discard").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(secondTab.getByTestId("profile-name")).toHaveValue(renamed);
  await expect(secondTab.getByTestId("profile-unsaved")).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId("profile-name")).toHaveValue(renamed);
});

test("ungespeicherte Eingaben im Profil: Der Wechsel der Seite fragt nach", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  await openProfile(page);

  const draft = `${person.name} Entwurf`;
  await page.getByTestId("profile-name").fill(draft);
  await expect(page.getByTestId("profile-unsaved")).toBeVisible();

  // „Abbrechen“ bleibt auf der Seite, die Eingabe steht noch da.
  await page.getByTestId("space-rail-item").click();
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
  await expect(page.getByTestId("profile-name")).toHaveValue(draft);

  // Bestätigt, geht es weiter; gespeichert wurde nichts.
  await page.getByTestId("space-rail-item").click();
  await page.getByTestId("alert-confirm").click();
  await expect(page.getByTestId("space-name")).toHaveText(space.name);
  await openView(page, "members");
  await expect(memberRow(page, person)).toBeVisible();
});

test("das Profil verweist für Adresse und Passwort auf die Kontoseiten von Keycloak", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await page.goto("/account");

  const link = page.getByTestId("account-console-link");
  await expect(link).toHaveAttribute("href", /\/realms\/nacho\/account/);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /noopener/);
});
