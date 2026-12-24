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

// Begins a sign-in through the provider in a browser that ends at a link to the person's address.
async function beginSignIn(page: Page, provider: { id: string }, person: Person): Promise<void> {
  await page.goto("/sign-in");
  await chooseProvider(page, provider);
  await signInAtProvider(page, person);
  await expect(page.getByTestId("sign-in-linking")).toBeVisible();
}

// Opens the link that the sign-in sent to the person's address, and waits for what the page lets this browser do.
async function openLink(page: Page, person: Person, next: "confirm" | "sign_in" | "other_browser"): Promise<string> {
  const link = linkIn(await mailWithLinkTo(person.email, CONFIRM_IDENTITY_LINK), CONFIRM_IDENTITY_LINK);
  await page.goto(link);
  await expect(page).toHaveURL(/\/confirm-identity$/);
  await expect(page.getByTestId("confirm-identity-link")).toHaveAttribute("data-next", next);
  await expect(page.getByTestId("confirm-identity-account")).toHaveText(person.email);
  return link;
}

// The link, opened in the browser that began the sign-in and confirmed.
async function confirmLink(page: Page, person: Person): Promise<void> {
  await openLink(page, person, "confirm");
  await expect(page.getByTestId("confirm-identity-elsewhere")).toHaveCount(0);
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

  // The page says what it links to which account. The link links; the account signs in through the provider next, which
  // knows the person already.
  await openLink(other, person, "confirm");
  await expect(other.getByTestId("confirm-identity-provider")).toHaveText(TRUSTED.name);
  await expect(other.getByTestId("confirm-identity-identity")).toHaveText(person.email);
  await other.getByTestId("confirm-identity-submit").click();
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

test("in another browser, the link asks for the account's password before it links", async ({
  page,
  newSession,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  await atProvider(person);
  await beginSignIn(await newSession(), UNTRUSTED, person);

  const elsewhere = await newSession();
  await openLink(elsewhere, person, "sign_in");
  await expect(elsewhere.getByTestId("confirm-identity-submit")).toHaveCount(0);
  await expect(elsewhere.getByTestId("provider-buttons")).toHaveCount(0);

  // A wrong password leaves the page as it is.
  guard.allowStatus(401, "/auth/sign-ins");
  await elsewhere.getByTestId("confirm-identity-password").fill("not the password");
  await elsewhere.getByTestId("confirm-identity-password-submit").click();
  await expect(elsewhere.getByTestId("confirm-identity-password-error")).toHaveAttribute(
    "data-code",
    "invalid_credentials",
  );
  await elsewhere.getByTestId("confirm-identity-password").fill(person.password);
  await elsewhere.getByTestId("confirm-identity-password-submit").click();
  await expect(elsewhere.getByTestId("confirm-identity-link")).toHaveAttribute("data-next", "confirm");
  await elsewhere.getByTestId("confirm-identity-submit").click();
  await expect(elsewhere.getByTestId("confirm-identity-linked")).toContainText(UNTRUSTED.name);
  await elsewhere.getByTestId("confirm-identity-continue").click();
  await expectShell(elsewhere, person);

  await openProfile(elsewhere);
  await expect(elsewhere.getByTestId(`provider-state-${UNTRUSTED.id}`)).toHaveAttribute("data-state", "on");
});

test("in another browser, a provider that is linked already leads back to the link", async ({ page, newSession }) => {
  // The account came through the trusted provider and has no password.
  const person = await atProvider(newPerson());
  await page.goto("/sign-in");
  await chooseProvider(page, TRUSTED);
  await signInAtProvider(page, person);
  await expectShell(page, person);
  await beginSignIn(await newSession(), UNTRUSTED, person);

  const elsewhere = await newSession();
  await openLink(elsewhere, person, "sign_in");
  await expect(elsewhere.getByTestId("confirm-identity-password-form")).toHaveCount(0);
  await expect(elsewhere.getByTestId(`provider-${UNTRUSTED.id}`)).toHaveCount(0);
  await chooseProvider(elsewhere, TRUSTED);
  await signInAtProvider(elsewhere, person);
  await expect(elsewhere).toHaveURL(/\/confirm-identity$/);
  await expect(elsewhere.getByTestId("confirm-identity-link")).toHaveAttribute("data-next", "confirm");
  await elsewhere.getByTestId("confirm-identity-submit").click();
  await expect(elsewhere.getByTestId("confirm-identity-linked")).toContainText(UNTRUSTED.name);
});

test("a new address gets its account only in the browser that began the sign-in", async ({ page, newSession }) => {
  const person = await atProvider(newPerson());
  await beginSignIn(page, UNTRUSTED, person);

  const elsewhere = await newSession();
  await openLink(elsewhere, person, "other_browser");
  await expect(elsewhere.getByTestId("confirm-identity-elsewhere")).toBeVisible();
  await expect(elsewhere.getByTestId("confirm-identity-submit")).toHaveCount(0);
  await expect(elsewhere.getByTestId("confirm-identity-sign-in")).toHaveCount(0);

  await confirmLink(page, person);
  await expectShell(page, person);
});

test("whoever did not begin the sign-in turns the link down, and it links nothing any more", async ({
  page,
  newSession,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  await atProvider(person);
  const stranger = await newSession();
  await beginSignIn(stranger, UNTRUSTED, person);

  // Signed in to the account already: the page would confirm at once, and "This was not me" stands next to it.
  const link = await openLink(page, person, "confirm");
  await expect(page.getByTestId("confirm-identity-elsewhere")).toBeVisible();
  await page.getByTestId("confirm-identity-reject").click();
  await expect(page.getByTestId("confirm-identity-rejected")).toBeVisible();

  guard.allowStatus(410, "/auth/identity-lookups");
  await stranger.goto(link);
  await expect(stranger.getByTestId("confirm-identity-gone")).toHaveAttribute("data-code", "link_invalid");
  await page.goto("/");
  await openProfile(page);
  await expect(page.getByTestId(`provider-state-${UNTRUSTED.id}`)).toHaveAttribute("data-state", "off");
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
