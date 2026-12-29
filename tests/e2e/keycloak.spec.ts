import type { Page } from "@playwright/test";
import { expectShell, signOut, timeZoneSaved } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import {
  createAtProvider,
  endAtProvider,
  onlyProvider,
  providerAccess,
  removeFromProvider,
  signInAtProvider,
} from "./support/provider.ts";
import { newPerson, type Person } from "./support/sign-in.ts";

// An installation that keeps its Keycloak and signs people in only through it, as an identity provider of the sign-in
// (docs/specification.md 5.3): no password of Nacho's own, every address the provider confirms gets an account, and the
// session follows the provider's. task test:install:keycloak runs these tests in an installation of its own
// (tests/chart/install/keycloak-provider.yaml); everywhere else they are skipped.
test.skip(!onlyProvider || !providerAccess, "only in the installation of task test:install:keycloak");

const created: Person[] = [];

async function atProvider(person: Person): Promise<Person> {
  await createAtProvider(person);
  created.push(person);
  return person;
}

test.afterAll(async () => {
  for (const person of created.splice(0)) {
    await removeFromProvider(person).catch(() => undefined);
  }
});

// The application leads to the sign-in, and the sign-in straight to the provider: there is no page of Nacho's own
// in between.
async function signInThroughKeycloak(page: Page, person: Person): Promise<void> {
  await page.goto("/");
  await signInAtProvider(page, person);
  await expectShell(page, person);
}

test("the sign-in leads straight to Keycloak, and a new person arrives with the name it knows", {
  tag: "@keycloak",
}, async ({ page, guard }) => {
  // Without a session the application meets 401 before it leads to the sign-in.
  guard.allowSignedOut();
  const person = await atProvider(newPerson());
  // The account has its name from the start, so the page saves the time zone right after the sign-in.
  const saved = timeZoneSaved(page);
  await signInThroughKeycloak(page, person);
  expect((await saved).status()).toBe(200);

  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-name")).toHaveText(person.name);
  await page.keyboard.press("Escape");
  // The settings offer no password: there is none.
  await page.goto("/account");
  await expect(page.getByTestId("security-email")).toBeVisible();
  await expect(page.getByTestId("security-password")).toHaveCount(0);
});

test("signing out ends the session at Keycloak, and Keycloak's end ends the session here", {
  tag: "@keycloak",
}, async ({ page, newSession, guard }) => {
  guard.allowSignedOut();
  const person = await atProvider(newPerson());
  await signInThroughKeycloak(page, person);

  // Signed out at Keycloak: it reports the end through the back channel.
  await endAtProvider(person);
  await expect(page.getByTestId("signed-out")).toBeVisible({ timeout: 15_000 });

  // Signed out here: Keycloak's session ends too, and the next sign-in there asks for the password again.
  const other = await newSession();
  await signInThroughKeycloak(other, person);
  await signOut(other);
  await expect
    .poll(
      async () => {
        await other.goto("/auth/login");
        return other.url();
      },
      { message: "Keycloak still knows the session", timeout: 15_000 },
    )
    .toMatch(/\/auth\/realms\/e2e\//);
});
