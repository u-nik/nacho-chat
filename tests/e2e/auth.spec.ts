import { apiError, expectShell, signOut, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import {
  backToSignIn,
  enterOneTimeCode,
  enterWrongOneTimeCode,
  expectAddressLabel,
  expectConfirmationAskedOnce,
  expectErrorPage,
  expectOneTimeCodePage,
  expectOneTimeCodeRefused,
  expectRegistrationPage,
  expectSignedOutAtKeycloak,
  openLinkFromKeycloak,
  setUpOneTimeCode,
  signOutAtKeycloak,
  submitRegistration,
} from "./support/keycloak.ts";
import { builtInSignIn, expectSignInPage, expectSignInRefused, newPerson, signIn } from "./support/sign-in.ts";

// Where the installation signs people in itself, Keycloak's pages and its back channel are not there; its own pages
// are in sign-in.spec.ts (docs/specification.md 5.3).
const KEYCLOAK_ONLY = "Keycloak's pages, events or back channel";
import {
  adminAccess,
  createAccount,
  realmEvents,
  requireOneTimeCode,
  sendExpiringLink,
  signInErrors,
} from "./support/keycloak-admin.ts";

test("registration with a confirmed email address leads into the application", { tag: ["@stores", "@keycloak"] }, async ({
  page,
}) => {
  const person = newPerson();
  await signUp(page, person);

  // The session is tied to the cookie, not to the page.
  await page.reload();
  await expectShell(page, person);
});

test("without a session, the application leads to sign-in", async ({ page, guard }) => {
  guard.allowSignedOut();
  await page.goto("/");
  await expectSignInPage(page);
});

test("the sign-in and the registration call the address field E-Mail-Adresse", async ({ page, guard }) => {
  test.skip(builtInSignIn, KEYCLOAK_ONLY);
  guard.allowSignedOut();
  await page.goto("/");
  await expectSignInPage(page);
  await expectAddressLabel(page, "E-Mail-Adresse");

  // The registration's field takes its label from the realm's user profile, the sign-in's from the theme's texts.
  await page.goto("/auth/register");
  await expectRegistrationPage(page);
  await expectAddressLabel(page, "E-Mail-Adresse");
});

test("the page that asks to confirm the address says so once", async ({ page }) => {
  test.skip(builtInSignIn, KEYCLOAK_ONLY);
  const person = newPerson();
  await page.goto("/auth/register");
  await submitRegistration(page, person);

  await expectConfirmationAskedOnce(page, person);
});

test("a link from an email whose time has run out shows the theme's text", async ({ page }) => {
  test.skip(builtInSignIn, KEYCLOAK_ONLY);
  test.skip(!adminAccess, "no access to the Keycloak Admin API");
  const person = newPerson();
  await createAccount(person);
  await sendExpiringLink(person);

  // This browser has no sign-in under way at Keycloak.
  await openLinkFromKeycloak(page, person);
  await expectErrorPage(page, "Dieser Link gilt nicht mehr. Melde dich an, um fortzufahren.");
});

test("an account with a one-time code signs in on the theme's page for it", { tag: "@keycloak" }, async ({
  page,
  guard,
}) => {
  test.skip(builtInSignIn, KEYCLOAK_ONLY);
  test.skip(!adminAccess, "no access to the Keycloak Admin API");
  // Keycloak takes each code once: the second sign-in waits up to 30 seconds for the next one.
  test.slow();
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);
  await requireOneTimeCode(person);
  await signOut(page);
  await expectSignedOutAtKeycloak(page);

  await page.getByTestId("sign-in").click();
  await expectSignInPage(page);
  await signIn(page, person);
  const authenticator = await setUpOneTimeCode(page);
  await expectShell(page, person);
  await signOut(page);
  await expectSignedOutAtKeycloak(page);

  await page.getByTestId("sign-in").click();
  await expectSignInPage(page);
  await signIn(page, person);
  await expectOneTimeCodePage(page);
  await enterWrongOneTimeCode(page, authenticator);
  await expectOneTimeCodeRefused(page);

  await backToSignIn(page);
  await signIn(page, person);
  await expectOneTimeCodePage(page);
  await enterOneTimeCode(page, authenticator);
  await expectShell(page, person);
});

test("signing out ends the session in every tab and at Keycloak", { tag: "@keycloak" }, async ({
  context,
  page,
  guard,
}) => {
  test.skip(builtInSignIn, KEYCLOAK_ONLY);
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);

  const secondTab = await context.newPage();
  await secondTab.goto("/");
  await expectShell(secondTab, person);

  await signOut(page);
  // The second tab learns of it through its real-time connection, without anyone doing anything there.
  await expect(secondTab.getByTestId("signed-out")).toBeVisible();

  // Keycloak ends its session too: the next sign-in asks for the password again.
  await expectSignedOutAtKeycloak(secondTab);
  await secondTab.getByTestId("sign-in").click();
  await expectSignInPage(secondTab);
  await signIn(secondTab, person);
  // The name is already given; the question for it does not come again.
  await expectShell(secondTab, person);
});

test("if Keycloak signs the person out, the session ends in Nacho too", { tag: "@keycloak" }, async ({
  context,
  page,
  guard,
}) => {
  test.skip(builtInSignIn, KEYCLOAK_ONLY);
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);

  // The sign-out happens at Keycloak, in another tab; Nacho learns of it through the back channel.
  const keycloakTab = await context.newPage();
  await signOutAtKeycloak(keycloakTab);

  await expect(page.getByTestId("signed-out")).toBeVisible();
  // The session has ended, not just the display: a new visit leads to sign-in.
  await keycloakTab.goto("/");
  await expectSignInPage(keycloakTab);
});

test("Keycloak stores a failed sign-in in its events, not in its log", async ({ page, newSession, guard }) => {
  test.skip(builtInSignIn, KEYCLOAK_ONLY);
  test.skip(!adminAccess, "no access to the Keycloak Admin API");
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);

  const other = await newSession();
  await other.goto("/");
  await expectSignInPage(other);
  await signIn(other, { ...person, password: `${person.password}-falsch` });
  await expectSignInRefused(other);

  // 30 days in the Keycloak database (docs/specification.md 5.3), but without a listener: jboss-logging
  // would write the event with email and IP address to the log (4.3).
  const events = await realmEvents();
  expect(events.eventsEnabled).toBe(true);
  expect(events.eventsListeners).toEqual([]);
  await expect.poll(() => signInErrors(person)).toEqual(["invalid_user_credentials"]);
});

test("a response from Keycloak without a started sign-in shows the error page", async ({ page }) => {
  await page.goto("/auth/callback?state=unbekannt&code=unbekannt");

  await expect(page.getByTestId("login-failed")).toBeVisible();
  await expect(page.getByTestId("login-failed-reason")).toHaveAttribute("data-reason", "expired");
});

test("where everybody may register, the error page of the sign-in offers registration", async ({ page }) => {
  // The local cluster runs with open registration (docs/specification.md 3.17); without it, the link is missing.
  await page.goto("/login-failed?reason=denied");

  await expect(page.getByTestId("login-failed-reason")).toHaveAttribute("data-reason", "denied");
  await expect(page.getByTestId("login-failed-register")).toHaveAttribute("href", "/auth/register?returnTo=%2F");
});

test("while the account loads, a loading state shows instead of an empty page", async ({ page, guard }) => {
  guard.allowSignedOut();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The single call at startup brings the account along.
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

test("a link is preloaded without hovering over it leading to sign-in", async ({ page, guard }) => {
  guard.allowSignedOut();
  await page.goto("/gibt-es-nicht");
  await expect(page.getByTestId("not-found")).toBeVisible();

  const preloaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/bootstrap");
  await page.getByTestId("not-found-home").hover();
  expect((await preloaded).status()).toBe(401);
  // A redirect to sign-in would be under way by now.
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("not-found")).toBeVisible();
});

test("if signing out fails, the account menu names the error and its reference", async ({ page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  guard.allowStatus(500, "/api/v1/session");
  await page.route("**/api/v1/session", (route) => route.fulfill(apiError(500, "internal")));

  await page.getByTestId("account-menu").click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("sign-out-error")).toContainText("e2e-internal");
  // The session still exists, and the attempt can be repeated.
  await expect(page.getByTestId("sign-out")).toBeEnabled();
});
