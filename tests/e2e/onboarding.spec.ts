import { answerName, expectShell } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson, register } from "./support/keycloak.ts";

test("beim ersten Login fragt Nacho nach dem Namen, und er steht danach im Profil", async ({ page }) => {
  const person = newPerson();
  await register(page, person);

  // Vor dem Namen gibt es nichts anderes: kein Grundgerüst, keine Space-Leiste.
  await expect(page.getByTestId("name-gate")).toBeVisible();
  await expect(page.getByTestId("account-email")).toHaveAttribute("data-email", person.email);
  await expect(page.getByTestId("app-shell")).toHaveCount(0);

  // Ohne Namen geht es nicht weiter, und das Feld sagt, warum: erst nach dem Versuch, nicht schon beim Tippen.
  await page.getByTestId("name-input").fill("   ");
  await expect(page.getByTestId("name-input")).toHaveValue("   ");
  await expect(page.getByTestId("name-input-error")).toHaveCount(0);
  await page.getByTestId("name-submit").click();
  await expect(page.getByTestId("name-input-error")).toHaveAttribute("data-code", "required");

  await answerName(page, person);
  await expectShell(page, person);
  await expect(page.getByTestId("start")).toBeVisible();

  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-name")).toHaveText(person.name);
  await page.getByTestId("account-profile").click();
  await expect(page.getByTestId("profile")).toBeVisible();
  await expect(page.getByTestId("profile-name")).toHaveValue(person.name);
  await expect(page.getByTestId("profile-email")).toHaveText(person.email);

  // Die Frage kommt kein zweites Mal.
  await page.reload();
  await expect(page.getByTestId("profile-name")).toHaveValue(person.name);
  await expect(page.getByTestId("name-gate")).toHaveCount(0);
});

test("nach der Frage nach dem Namen geht es dort weiter, wohin die Person wollte", async ({ page }) => {
  const person = newPerson();
  await register(page, person);
  await expect(page.getByTestId("name-gate")).toBeVisible();

  await page.goto("/account");
  await answerName(page, person);

  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByTestId("profile")).toBeVisible();
});
