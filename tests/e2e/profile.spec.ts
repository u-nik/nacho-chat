import { expect, test } from "@playwright/test";
import { createSpace, expectShell, memberRow, signUp } from "./support/app.ts";
import { newPerson } from "./support/keycloak.ts";

test("die Sprache im Profil stellt die Oberfläche sofort um", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await page.getByTestId("account-menu").click();
  await page.getByTestId("account-profile").click();
  await expect(page.getByTestId("profile")).toBeVisible();

  // Ohne eigene Einstellung gilt die Sprache des Browsers (de-DE aus playwright.config.ts).
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(page.getByRole("heading", { level: 1, name: "Profil", exact: true })).toBeVisible();

  await page.getByTestId("profile-locale").selectOption("en");
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1, name: "Profile", exact: true })).toBeVisible();
  await expect(page.getByTestId("profile-unsaved")).toHaveCount(0);

  // Die Einstellung gehört zum Account, nicht zum Browser.
  await page.reload();
  await expectShell(page, person);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByTestId("profile-locale")).toHaveValue("en");
});

test("ein neuer Name im Profil gilt in den Spaces der Person", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await createSpace(page);
  await expect(memberRow(page, person)).toBeVisible();

  await page.getByTestId("account-menu").click();
  await page.getByTestId("account-profile").click();
  const renamed = { ...person, name: `${person.name} neu` };
  await page.getByTestId("profile-name").fill(renamed.name);
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();

  await page.getByTestId("space-rail-item").click();
  await expect(memberRow(page, renamed)).toBeVisible();
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-name")).toHaveText(renamed.name);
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
