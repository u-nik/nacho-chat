import { answerName, expectShell } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson, register } from "./support/keycloak.ts";

test("at the first sign-in Nacho asks for the name, and it is in the profile afterwards", async ({ page }) => {
  const person = newPerson();
  await register(page, person);

  // Before the name there is nothing else: no shell, no Space rail.
  await expect(page.getByTestId("name-gate")).toBeVisible();
  await expect(page.getByTestId("account-email")).toHaveAttribute("data-email", person.email);
  await expect(page.getByTestId("app-shell")).toHaveCount(0);

  // Without a name there is no way forward, and the field says why: only after the attempt, not while typing.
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

  // The question does not come a second time.
  await page.reload();
  await expect(page.getByTestId("profile-name")).toHaveValue(person.name);
  await expect(page.getByTestId("name-gate")).toHaveCount(0);
});

test("after the question for the name, the person continues where they wanted to go", async ({ page }) => {
  const person = newPerson();
  await register(page, person);
  await expect(page.getByTestId("name-gate")).toBeVisible();

  await page.goto("/account");
  await answerName(page, person);

  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByTestId("profile")).toBeVisible();
});
