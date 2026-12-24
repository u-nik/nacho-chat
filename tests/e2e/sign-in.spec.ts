import { answerName, expectShell, signOut, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { mailsWithLinkTo } from "./support/mailbox.ts";
import {
  CREATE_PASSWORD_LINK,
  openNewPasswordLink,
  openPasswordLink,
  RESET_PASSWORD_LINK,
  setPassword,
  submitRegistration,
} from "./support/nacho-sign-in.ts";
import { expectSignInPage, expectSignInRefused, newPerson, signIn } from "./support/sign-in.ts";

// The pages of the sign-in (docs/specification.md 5.3): registering through a link to the address, signing in and out,
// a new password through a link.

test("registering: the address, the link from the email, the password, and into the application", async ({
  page,
  guard,
}) => {
  guard.allowSignedOut();
  const person = newPerson();
  await page.goto("/auth/register");
  await submitRegistration(page, person);
  await expect(page.getByTestId("check-email-text")).toContainText(person.email);

  // The secret is in the fragment of the link; the page takes it and removes it from the address.
  const link = await openPasswordLink(page, person, CREATE_PASSWORD_LINK);
  expect(new URL(link).hash).toHaveLength(44);
  await expect(page.getByTestId("new-password-form")).toBeVisible();
  await expect(page).toHaveURL(/\/create-password$/);

  // A password the rules refuse stays in the form, and the link stays good.
  await page.getByTestId("new-password").fill("zu kurz");
  await page.getByTestId("new-password-submit").click();
  await expect(page.getByTestId("new-password-error")).toHaveAttribute("data-code", "too_short");
  guard.allowStatus(400, "/auth/passwords");
  await page.getByTestId("new-password").fill("Password123");
  await page.getByTestId("new-password-submit").click();
  await expect(page.getByTestId("new-password-error")).toHaveAttribute("data-code", "too_common");
  await page.getByTestId("new-password").fill("nacho-2026!");
  await page.getByTestId("new-password-submit").click();
  await expect(page.getByTestId("new-password-error")).toHaveAttribute("data-code", "too_simple");
  await page.getByTestId("new-password").fill(person.password);
  await page.getByTestId("new-password-submit").click();
  await answerName(page, person);
  await expectShell(page, person);

  // The link holds once.
  guard.allowStatus(410, "/auth/passwords");
  await page.goto(link);
  await setPassword(page, "noch ein anderes Passwort");
  await expect(page.getByTestId("new-password-link-gone")).toHaveAttribute("data-code", "link_invalid");
  await expect(page.getByTestId("new-password-register")).toBeVisible();
});

test("registering an address that has an account: the page says the same, the email says what is going on", async ({
  page,
  newSession,
}) => {
  const person = newPerson();
  await signUp(page, person);

  const other = await newSession();
  await other.goto("/register");
  await submitRegistration(other, person);
  await expect(other.getByTestId("check-email-text")).toContainText(person.email);
  // No second link to set a password: a notice that leads to "Forgot your password?".
  await expect
    .poll(async () => (await mailsWithLinkTo(person.email, "https://", 1)).map((mail) => mail.Subject), {
      timeout: 15_000,
    })
    .toContainEqual(expect.stringContaining("schon einen Account"));
  expect(await mailsWithLinkTo(person.email, CREATE_PASSWORD_LINK, 1)).toHaveLength(1);
});

test("a wrong password and an unknown address are refused alike; the right password signs in", async ({
  page,
  newSession,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);

  guard.allowSignedOut();
  guard.allowStatus(401, "/auth/sign-ins");
  const other = await newSession();
  await other.goto("/");
  await expectSignInPage(other);
  await signIn(other, { ...person, password: `${person.password}-falsch` });
  await expectSignInRefused(other);
  await signIn(other, { ...person, email: `unbekannt-${person.email}` });
  await expectSignInRefused(other);
  await signIn(other, person);
  await expectShell(other, person);
});

test("wrong passwords from elsewhere lock the account there, not in the browser its password was used in", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowSignedOut();
  guard.allowStatus(401, "/auth/sign-ins");
  const person = newPerson();
  await signUp(page, person);
  await signOut(page);

  // Ten wrong passwords from a browser the account does not know: the right one is refused there too.
  const other = await newSession();
  await other.goto("/sign-in");
  for (const password of [...Array<string>(10).fill(`${person.password}-falsch`), person.password]) {
    const answer = other.waitForResponse((response) => new URL(response.url()).pathname === "/auth/sign-ins");
    await signIn(other, { ...person, password });
    expect((await answer).status()).toBe(401);
  }
  await expectSignInRefused(other);
  // The page says what helps: a browser the password was used in before, or a new password.
  await expect(other.getByTestId("sign-in-error")).toContainText("in einem Browser anmelden, in dem du dein Passwort schon benutzt hast");
  await expect(other.getByTestId("sign-in-error")).toContainText("Passwort vergessen?");

  await page.goto("/sign-in");
  await signIn(page, person);
  await expectShell(page, person);

  // The sign-in there gives nobody elsewhere another attempt.
  await signIn(other, person);
  await expectSignInRefused(other);
});

test("signing out ends the session in every tab, and signing in again asks for the password", async ({
  context,
  page,
  guard,
}) => {
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);
  const secondTab = await context.newPage();
  await secondTab.goto("/");
  await expectShell(secondTab, person);

  await signOut(page);
  await expect(secondTab.getByTestId("signed-out")).toBeVisible();
  await secondTab.getByTestId("sign-in").click();
  await expectSignInPage(secondTab);
  await signIn(secondTab, person);
  await expectShell(secondTab, person);
});

test("a forgotten password: the link from the email, a new password, every session ends", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);

  const other = await newSession();
  await other.goto("/sign-in");
  await other.getByTestId("sign-in-email").fill(person.email);
  await other.getByTestId("sign-in-forgot").click();
  await expect(other.getByTestId("forgot-password-email")).toHaveValue(person.email);
  await other.getByTestId("forgot-password-submit").click();
  await expect(other.getByTestId("check-email-text")).toContainText(person.email);

  await openNewPasswordLink(other, person, RESET_PASSWORD_LINK, []);
  await expect(other).toHaveURL(/\/reset-password$/);
  const newPassword = `${person.password}-neu`;
  await setPassword(other, newPassword);

  // Signed in nowhere any more: the first browser learns of it at once, the second goes to the sign-in.
  await expect(page.getByTestId("signed-out")).toBeVisible();
  await expect(other.getByTestId("sign-in-password-set")).toBeVisible();
  guard.allowStatus(401, "/auth/sign-ins");
  await signIn(other, person);
  await expectSignInRefused(other);
  await signIn(other, { ...person, password: newPassword });
  await expectShell(other, person);
});

test("sending the email again: a new link, the earlier one holds no more", async ({ page, guard }) => {
  guard.allowSignedOut();
  guard.allowStatus(410, "/auth/passwords");
  const person = newPerson();
  await page.goto("/register");
  await submitRegistration(page, person);
  const [first] = await mailsWithLinkTo(person.email, CREATE_PASSWORD_LINK, 1);
  // The captcha solves a new challenge first: a solution counts once.
  await expect(page.getByTestId("check-email-again")).toBeEnabled({ timeout: 30_000 });
  await page.getByTestId("check-email-again").click();
  await expect(page.getByTestId("check-email-again-done")).toBeVisible();
  await mailsWithLinkTo(person.email, CREATE_PASSWORD_LINK, 2);

  const firstLink = first?.Text.split(/\s+/).find((word) => word.startsWith(CREATE_PASSWORD_LINK)) ?? "";
  await page.goto(firstLink);
  await setPassword(page, person.password);
  await expect(page.getByTestId("new-password-link-gone")).toHaveAttribute("data-code", "link_invalid");
});
