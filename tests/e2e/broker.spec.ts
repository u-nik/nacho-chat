import type { Page } from "@playwright/test";
import { expectShell, openProfile, signOut, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { linkIn, mailWithLinkTo } from "./support/mailbox.ts";
import { CONFIRM_IDENTITY_LINK } from "./support/nacho-sign-in.ts";
import {
  chooseProvider,
  createAtProvider,
  endAtProvider,
  providerAccess,
  removeFromProvider,
  signInAtProvider,
  TRUSTED,
  UNTRUSTED,
} from "./support/provider.ts";
import { expectSignInPage, newPerson, type Person, signIn } from "./support/sign-in.ts";

// Identity providers of the built-in sign-in (docs/specification.md 5.3, phase 4), against the local Keycloak with the
// realm e2e, named once trusted, like a company's Keycloak, and once not, like Microsoft (dev/values.providers.yaml).
// Whoever starts Playwright without the task has no access to its admin API; `task test:e2e` passes it through.
test.skip(!providerAccess, "no access to the provider's admin API");

const created: Person[] = [];

async function atProvider(person: Person, options?: { confirmed?: boolean }): Promise<Person> {
  await createAtProvider(person, options);
  created.push(person);
  return person;
}

test.afterAll(async () => {
  for (const person of created.splice(0)) {
    await removeFromProvider(person).catch(() => undefined);
  }
});

async function expectName(page: Page, person: Person): Promise<void> {
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-name")).toHaveText(person.name);
  await page.keyboard.press("Escape");
}

// The link that the sign-in sent to the person's address, opened and confirmed in page.
async function confirmLink(page: Page, person: Person): Promise<void> {
  await page.goto(linkIn(await mailWithLinkTo(person.email, CONFIRM_IDENTITY_LINK), CONFIRM_IDENTITY_LINK));
  await expect(page).toHaveURL(/\/confirm-identity$/);
  await page.getByTestId("confirm-identity-submit").click();
}

test("through a trusted provider, a new address leads straight into the application, with the provider's name", async ({
  page,
}) => {
  const person = await atProvider(newPerson());
  await page.goto("/sign-in");
  await chooseProvider(page, TRUSTED);
  await signInAtProvider(page, person);
  await expectShell(page, person);
  await expectName(page, person);
});

test("through a provider that is not trusted, a new address gets its account after the link sent to it", async ({
  page,
}) => {
  const person = await atProvider(newPerson());
  await page.goto("/sign-in");
  await chooseProvider(page, UNTRUSTED);
  await signInAtProvider(page, person);
  await expectSignInPage(page);
  await expect(page.getByTestId("sign-in-linking").locator("[data-linking]")).toHaveAttribute(
    "data-linking",
    "confirm",
  );
  await expect(page.getByTestId("sign-in-linking")).toContainText(person.email);

  await confirmLink(page, person);
  await expectShell(page, person);
  await expectName(page, person);
});

test("a trusted provider that has not confirmed the address gets the link as well", async ({ page }) => {
  const person = await atProvider(newPerson(), { confirmed: false });
  await page.goto("/sign-in");
  await chooseProvider(page, TRUSTED);
  await signInAtProvider(page, person);
  await expect(page.getByTestId("sign-in-linking").locator("[data-linking]")).toHaveAttribute(
    "data-linking",
    "confirm",
  );
  await confirmLink(page, person);
  await expectShell(page, person);
});

test("an address that has an account links the provider after the link sent to it, and keeps its name", async ({
  page,
  newSession,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const atKeycloak = await atProvider({ ...person, name: `${person.name} Keycloak` });

  const other = await newSession();
  await other.goto("/sign-in");
  await chooseProvider(other, TRUSTED);
  await signInAtProvider(other, atKeycloak);
  await expect(other.getByTestId("sign-in-linking").locator("[data-linking]")).toHaveAttribute(
    "data-linking",
    "account",
  );

  // The link links; the account signs in through the provider next, which knows the person already.
  await confirmLink(other, person);
  await expect(other.getByTestId("confirm-identity-linked")).toContainText(TRUSTED.name);
  await other.getByTestId("confirm-identity-continue").click();
  await expectShell(other, person);
  await expectName(other, person);
});

test("an address that has an account links the provider when it signs in with its password in the same browser", async ({
  page,
  newSession,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  await atProvider(person);

  guard.allowSignedOut();
  const other = await newSession();
  await other.goto("/sign-in");
  await chooseProvider(other, UNTRUSTED);
  await signInAtProvider(other, person);
  await expect(other.getByTestId("sign-in-linking")).toBeVisible();
  await signIn(other, person);
  await expectShell(other, person);

  // Linked: the next sign-in through the provider goes straight in.
  await signOut(other);
  await other.goto("/sign-in");
  await chooseProvider(other, UNTRUSTED);
  await expectShell(other, person);
});

test("a provider that follows the session ends it when the person signs out there, and the reverse", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowSignedOut();
  const person = await atProvider(newPerson());
  await page.goto("/sign-in");
  await chooseProvider(page, TRUSTED);
  await signInAtProvider(page, person);
  await expectShell(page, person);

  // Signed out at the provider: it reports the end through the back channel.
  await endAtProvider(person);
  await expect(page.getByTestId("signed-out")).toBeVisible({ timeout: 15_000 });

  // Signed out here: the provider's session ends too, and the next sign-in there asks again.
  const other = await newSession();
  await other.goto("/sign-in");
  await chooseProvider(other, TRUSTED);
  await signInAtProvider(other, person);
  await expectShell(other, person);
  await signOut(other);
  await expect
    .poll(
      async () => {
        await other.goto("/sign-in");
        await chooseProvider(other, TRUSTED);
        return other.url();
      },
      { message: "the provider still knows the session", timeout: 15_000 },
    )
    .toMatch(/\/auth\/realms\/e2e\//);
});

test("in the settings, a provider is linked through its sign-in and unlinked with the password", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await atProvider(person);
  await openProfile(page);
  const state = page.getByTestId(`provider-state-${TRUSTED.id}`);
  await expect(state).toHaveAttribute("data-state", "off");

  await page.getByTestId(`provider-link-${TRUSTED.id}`).click();
  await page.getByTestId("provider-link-password").fill(person.password);
  await page.getByTestId("provider-link-submit").click();
  await signInAtProvider(page, person);
  await expect(page.getByTestId("toast-provider-linked")).toBeVisible();
  await expect(state).toHaveAttribute("data-state", "on");

  await page.getByTestId(`provider-unlink-${TRUSTED.id}`).click();
  await page.getByTestId("provider-unlink-password").fill(person.password);
  await page.getByTestId("provider-unlink-submit").click();
  await expect(page.getByTestId("toast-provider-unlinked")).toBeVisible();
  await expect(state).toHaveAttribute("data-state", "off");
});
