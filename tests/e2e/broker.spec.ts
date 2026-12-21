import type { Page } from "@playwright/test";
import { expectShell, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { builtInSignIn } from "./support/sign-in.ts";
import {
  confirmAddress,
  expectAccountExists,
  expectNoAccountForProvider,
  linkExistingAccount,
  newPerson,
  type Person,
  signInThrough,
} from "./support/keycloak.ts";
import {
  accountExists,
  adminAccess,
  createProviderAccount,
  newProvider,
  removeProvider,
  setUpProvider,
} from "./support/keycloak-admin.ts";

// Google and Microsoft cannot be reached without credentials. A stand-in checks the path through Keycloak and the
// application: a provider that this run sets up itself (docs/specification.md 5.3).
// The provider belongs to all tests in this file, so they run one after another in one process.
test.describe.configure({ mode: "serial" });
// Whoever starts Playwright without the task has no access; `task test:e2e` passes it through and aborts without it.
test.skip(!adminAccess, "no access to the Keycloak Admin API");
// Where the installation signs people in itself there is no realm to broker into; phase 4 of #155 brings providers
// over OpenID Connect, and with them this test against a Keycloak as a provider (docs/specification.md 5.3).
test.skip(builtInSignIn, "no Keycloak signs people in");

// The names are fixed before anything is created: this way `afterAll` also cleans up what a failed setup leaves
// behind.
const provider = newProvider();

test.beforeAll(async () => {
  await setUpProvider(provider);
});

test.afterAll(async () => {
  await removeProvider(provider);
});

async function expectName(page: Page, person: Person): Promise<void> {
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-name")).toHaveText(person.name);
}

test("through a provider whose addresses count as confirmed, the way leads straight into the application", async ({
  page,
}) => {
  const person = newPerson();
  await createProviderAccount(provider, person);

  await page.goto("/auth/login");
  await signInThrough(page, provider.trusted, provider.realm, person);

  // The provider brings the name along; the application does not ask for it again.
  await expectShell(page, person);
  await expectName(page, person);
});

test("if the provider does not vouch for the address, the person confirms it via the link from the email", async ({
  page,
}) => {
  const person = newPerson();
  await createProviderAccount(provider, person);

  await page.goto("/auth/login");
  await signInThrough(page, provider.untrusted, provider.realm, person);
  await confirmAddress(page, person);

  await expectShell(page, person);
  await expectName(page, person);
});

test("if a trusted provider reports the address as unconfirmed, Keycloak still has it confirmed", async ({
  page,
}) => {
  const person = newPerson();
  await createProviderAccount(provider, person, { emailVerified: false });

  await page.goto("/auth/login");
  await signInThrough(page, provider.trusted, provider.realm, person);
  await confirmAddress(page, person);

  await expectShell(page, person);
});

// Whether Keycloak trusts the provider's address changes nothing here: an existing account is never handed over on
// the provider's word alone.
for (const [level, alias] of [
  ["trusted", provider.trusted],
  ["not trusted", provider.untrusted],
] as const) {
  test(`if an account already exists for the address, only the link sent to that address connects the sign-in with it (provider ${level})`, async ({
    page,
    newSession,
  }) => {
    const person = newPerson();
    await signUp(page, person);
    // At the provider the same person has a different name; their name in Nacho stays the one they gave there.
    await createProviderAccount(provider, { ...person, name: "Anders Benannt" });

    const other = await newSession();
    await other.goto("/auth/login");
    await signInThrough(other, alias, provider.realm, person);
    // Keycloak does not take the provider's word alone that the account belongs to this person.
    await expectAccountExists(other);
    await linkExistingAccount(other, person);

    await expectShell(other, person);
    await expectName(other, person);

    // The connection lasts: another browser gets in through the provider without a confirmation prompt.
    const later = await newSession();
    await later.goto("/auth/login");
    await signInThrough(later, alias, provider.realm, person);
    await expectShell(later, person);
  });
}

// With registration off (docs/specification.md 3.17), Google and Microsoft sign in to existing accounts only. The
// local cluster allows registration; the stand-in uses the flow of the installations without it.
test("without registration, a provider creates no account for an unknown address", async ({ page }) => {
  const person = newPerson();
  await createProviderAccount(provider, person);

  await page.goto("/auth/login");
  await signInThrough(page, provider.linkOnly, provider.realm, person);

  await expectNoAccountForProvider(page, person);
  expect(await accountExists(person)).toBe(false);
});

test("without registration, a provider signs in to an existing account once the link sent to its address confirms it", async ({
  page,
  newSession,
}) => {
  const person = newPerson();
  await signUp(page, person);
  await createProviderAccount(provider, person);

  const other = await newSession();
  await other.goto("/auth/login");
  await signInThrough(other, provider.linkOnly, provider.realm, person);
  await expectAccountExists(other);
  await linkExistingAccount(other, person);

  await expectShell(other, person);
  await expectName(other, person);
});
