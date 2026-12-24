import { cancelAlert, expectShell, openProfile, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { linkIn, mailsWithLinkTo, mailWithLinkTo } from "./support/mailbox.ts";
import { CONFIRM_EMAIL_LINK } from "./support/nacho-sign-in.ts";
import { expectSignInPage, expectSignInRefused, newPerson, signIn } from "./support/sign-in.ts";
import { currentPeriod, nextOneTimeCode, oneTimeCode, wrongOneTimeCode } from "./support/totp.ts";

// The account's sign-in in its settings (docs/specification.md 5.3, phase 3): the password, the address and the
// one-time codes.

// The notice to an address, in the language of the account.
const ADDRESS_NOTICE =
  /E-Mail-Adresse deines Accounts bei Nacho wurde geändert|email address of your account on Nacho changed/;

test("one-time codes: set up with a code of the app, asked for at the sign-in, a recovery code once, turned off", async ({
  page,
  newSession,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  const state = page.getByTestId("one-time-codes-state");
  await expect(state).toHaveAttribute("data-state", "off");

  await page.getByTestId("one-time-codes-setup").click();
  const dialog = page.getByTestId("one-time-codes-dialog");
  await expect(dialog.getByTestId("qr-code")).toBeVisible();
  const authenticator = {
    secret: (await dialog.getByTestId("one-time-codes-secret").inputValue()).replaceAll(" ", ""),
    usedPeriod: currentPeriod(),
  };
  guard.allowStatus(400, "/api/v1/account/one-time-codes");
  await dialog.getByTestId("one-time-codes-code").fill(wrongOneTimeCode(authenticator));
  await dialog.getByTestId("one-time-codes-password").fill(person.password);
  await dialog.getByTestId("one-time-codes-submit").click();
  await expect(dialog.getByTestId("one-time-codes-code-error")).toHaveAttribute("data-code", "wrong");
  await dialog.getByTestId("one-time-codes-code").fill(oneTimeCode(authenticator.secret, authenticator.usedPeriod));
  await dialog.getByTestId("one-time-codes-submit").click();

  // The recovery codes, this once; once downloaded, the dialog closes without asking.
  const codes = dialog.getByTestId("recovery-code");
  await expect(codes).toHaveCount(10);
  const recovery = await codes.allInnerTexts();
  const download = page.waitForEvent("download");
  await dialog.getByTestId("recovery-codes-download").click();
  expect((await download).suggestedFilename()).toMatch(/\.txt$/);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(state).toHaveAttribute("data-state", "on");

  // Signing in asks for the code after the password; the code the setup took counts no more.
  guard.allowSignedOut();
  const other = await newSession();
  await other.goto("/sign-in");
  await signIn(other, person);
  await expect(other.getByTestId("sign-in-code-form")).toBeVisible();
  await other.getByTestId("sign-in-code").fill(await nextOneTimeCode(authenticator));
  await other.getByTestId("sign-in-code-submit").click();
  await expectShell(other, person);

  // Without the app, a recovery code; each counts once.
  guard.allowStatus(401, "/auth/sign-in-codes");
  for (const [attempt, accepted] of [
    [recovery[0] ?? "", true],
    [recovery[0] ?? "", false],
  ] as const) {
    const third = await newSession();
    await third.goto("/sign-in");
    await signIn(third, person);
    await third.getByTestId("sign-in-code").fill(attempt);
    await third.getByTestId("sign-in-code-submit").click();
    if (accepted) {
      await expectShell(third, person);
    } else {
      await expect(third.getByTestId("sign-in-code-error")).toHaveAttribute("data-code", "invalid_credentials");
      // The password was right: the note is about the code.
      await expect(third.getByTestId("sign-in-code-error")).toContainText("Der Code stimmt nicht");
    }
  }
  await page.reload();
  await expect(state).toContainText("9");

  // New recovery codes replace the old ones; shown this once, closing asks first until they are saved or "Done".
  await page.getByTestId("recovery-codes-renew").click();
  const renew = page.getByTestId("recovery-codes-dialog");
  await renew.getByTestId("second-factor-renew-password").fill(person.password);
  await renew.getByTestId("second-factor-renew-submit").click();
  await expect(renew.getByTestId("recovery-code")).toHaveCount(10);
  await page.keyboard.press("Escape");
  await cancelAlert(page);
  await expect(renew.getByTestId("recovery-code")).toHaveCount(10);
  await renew.getByTestId("recovery-codes-done").click();
  await expect(renew).toBeHidden();
  await expect(state).toContainText("10");

  await page.getByTestId("one-time-codes-off").click();
  const off = page.getByTestId("one-time-codes-off-dialog");
  await off.getByTestId("second-factor-off-password").fill(person.password);
  await off.getByTestId("second-factor-off-submit").click();
  await expect(off).toBeHidden();
  await expect(state).toHaveAttribute("data-state", "off");
  await expect(page.getByTestId("one-time-codes-setup")).toBeFocused();
});

test("a new password: the current one confirms it, other devices are signed out, this one stays", async ({
  page,
  newSession,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  guard.allowSignedOut();
  const other = await newSession();
  await other.goto("/sign-in");
  await signIn(other, person);
  await expectShell(other, person);

  await openProfile(page);
  await page.getByTestId("password-change").click();
  const dialog = page.getByTestId("password-change-dialog");
  const newPassword = `${person.password}-neu`;
  guard.allowStatus(401, "/api/v1/account/password");
  await dialog.getByTestId("password-change-current").fill(`${person.password}-falsch`);
  await dialog.getByTestId("password-change-new").fill(newPassword);
  await dialog.getByTestId("password-change-submit").click();
  await expect(dialog.getByTestId("password-change-current-error")).toHaveAttribute("data-code", "wrong");
  await dialog.getByTestId("password-change-current").fill(person.password);
  await dialog.getByTestId("password-change-new").fill(person.email);
  await dialog.getByTestId("password-change-submit").click();
  await expect(dialog.getByTestId("password-change-new-error")).toHaveAttribute("data-code", "not_allowed");
  guard.allowStatus(400, "/api/v1/account/password");
  await dialog.getByTestId("password-change-new").fill("Password123");
  await dialog.getByTestId("password-change-submit").click();
  await expect(dialog.getByTestId("password-change-new-error")).toHaveAttribute("data-code", "too_common");
  await dialog.getByTestId("password-change-new").fill(newPassword);
  await dialog.getByTestId("password-change-submit").click();
  await expect(page.getByTestId("toast-password-changed")).toBeVisible();
  await expect(dialog).toBeHidden();

  await expect(other.getByTestId("signed-out")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("profile")).toBeVisible();

  guard.allowStatus(401, "/auth/sign-ins");
  const third = await newSession();
  await third.goto("/sign-in");
  await signIn(third, person);
  await expectSignInRefused(third);
  await signIn(third, { ...person, password: newPassword });
  await expectShell(third, person);
});

test("a new address: the link to it confirms it in any browser, the old one gets a notice", async ({
  page,
  newSession,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  const moved = { ...person, email: `neu-${person.email}` };

  await page.getByTestId("email-change").click();
  const dialog = page.getByTestId("email-change-dialog");
  await dialog.getByTestId("email-change-address").fill(person.email.toUpperCase());
  await dialog.getByTestId("email-change-password").fill(person.password);
  await dialog.getByTestId("email-change-submit").click();
  await expect(dialog.getByTestId("email-change-address-error")).toHaveAttribute("data-code", "reserved");
  await dialog.getByTestId("email-change-address").fill(moved.email);
  await dialog.getByTestId("email-change-submit").click();
  await expect(dialog.getByTestId("email-change-sent")).toContainText(moved.email);
  await dialog.getByTestId("email-change-done").click();
  await expect(dialog).toBeHidden();
  // Until the link is opened, the address stays.
  await expect(page.getByTestId("profile-email")).toHaveText(person.email);

  // The secret is in the fragment; the page takes it and confirms only with the button.
  const elsewhere = await newSession();
  const link = linkIn(await mailWithLinkTo(moved.email, CONFIRM_EMAIL_LINK), CONFIRM_EMAIL_LINK);
  const linkPage = await elsewhere.goto(link);
  await expect(elsewhere).toHaveURL(/\/confirm-email$/);
  await elsewhere.getByTestId("confirm-email-submit").click();
  await expect(elsewhere.getByTestId("confirm-email-done")).toBeVisible();
  // "Open Nacho" loads the application anew, so that the strict policy of the link's page stays behind with it (it
  // leaves out the object store of images and uploads).
  guard.allowSignedOut();
  const [opened] = await Promise.all([
    elsewhere.waitForResponse(
      (response) => response.request().resourceType() === "document" && new URL(response.url()).pathname === "/",
    ),
    elsewhere.getByTestId("confirm-email-open").click(),
  ]);
  expect(opened.headers()["content-security-policy"]).not.toBe(linkPage?.headers()["content-security-policy"]);
  await expect
    .poll(async () => (await mailsWithLinkTo(person.email, "https://", 2)).map((mail) => mail.Subject), {
      timeout: 15_000,
    })
    .toContainEqual(expect.stringMatching(ADDRESS_NOTICE));

  // The link holds once; a mail client opens it in a new tab.
  guard.allowStatus(410, "/auth/email-confirmations");
  const again = await elsewhere.context().newPage();
  await again.goto(link);
  await again.getByTestId("confirm-email-submit").click();
  await expect(again.getByTestId("confirm-email-gone")).toHaveAttribute("data-code", "link_invalid");

  await page.reload();
  await expect(page.getByTestId("profile-email")).toHaveText(moved.email);
  guard.allowSignedOut();
  guard.allowStatus(401, "/auth/sign-ins");
  const third = await newSession();
  await third.goto("/sign-in");
  await expectSignInPage(third);
  await signIn(third, person);
  await expectSignInRefused(third);
  await signIn(third, moved);
  await expectShell(third, moved);
});
