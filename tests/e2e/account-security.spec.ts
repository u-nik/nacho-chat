import type { Page } from "@playwright/test";
import {
  cancelAlert,
  confirmAlert,
  expectLayersClosed,
  expectShell,
  openProfile,
  signOut,
  signUp,
} from "./support/app.ts";
import { call } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { linkIn, mailsWithLinkTo, mailWithLinkTo } from "./support/mailbox.ts";
import { CONFIRM_EMAIL_LINK } from "./support/nacho-sign-in.ts";
import { addAuthenticator, answerAtOnce, resetCounter, submitPasskey } from "./support/passkeys.ts";
import { expectSignInPage, expectSignInRefused, newPerson, type Person, signIn } from "./support/sign-in.ts";
import { type Authenticator, currentPeriod, nextOneTimeCode, oneTimeCode, wrongOneTimeCode } from "./support/totp.ts";

// The account's sign-in in its settings (docs/specification.md 5.3): the password, the address, the one-time codes and
// the passkeys.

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
  const left = page.getByTestId("recovery-codes-state");
  await expect(left).toContainText("9");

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
  await expect(left).toContainText("10");

  await page.getByTestId("one-time-codes-off").click();
  const off = page.getByTestId("one-time-codes-off-dialog");
  await off.getByTestId("second-factor-off-password").fill(person.password);
  await off.getByTestId("second-factor-off-submit").click();
  await expect(off).toBeHidden();
  await expect(state).toHaveAttribute("data-state", "off");
  await expect(left).toBeHidden();
  await expect(page.getByTestId("one-time-codes-setup")).toBeFocused();
});

// Sets one-time codes up on the profile page, as the test above does step by step.
async function setUpOneTimeCodes(page: Page, person: Person): Promise<Authenticator> {
  await page.getByTestId("one-time-codes-setup").click();
  const dialog = page.getByTestId("one-time-codes-dialog");
  const authenticator = {
    secret: (await dialog.getByTestId("one-time-codes-secret").inputValue()).replaceAll(" ", ""),
    usedPeriod: currentPeriod(),
  };
  await dialog.getByTestId("one-time-codes-code").fill(oneTimeCode(authenticator.secret, authenticator.usedPeriod));
  await dialog.getByTestId("one-time-codes-password").fill(person.password);
  await dialog.getByTestId("one-time-codes-submit").click();
  await expect(dialog.getByTestId("recovery-code")).toHaveCount(10);
  await dialog.getByTestId("recovery-codes-done").click();
  await expect(dialog).toBeHidden();
  return authenticator;
}

test("a passkey: added with the password, asked for at the sign-in, a recovery code in its place", async ({
  page,
  newSession,
  guard,
}) => {
  const person = newPerson();
  const device = await addAuthenticator(page);
  await signUp(page, person);
  await openProfile(page);
  const state = page.getByTestId("passkeys-state");
  await expect(state).toHaveAttribute("data-state", "off");
  await expect(page.getByTestId("security-recovery-codes")).toBeHidden();

  // The password confirms it before the device is asked.
  guard.allowStatus(401, "/api/v1/account/passkey-setups");
  await submitPasskey(page, { ...person, password: `${person.password}-falsch` }, "Laptop");
  const dialog = page.getByTestId("passkey-add-dialog");
  await expect(dialog.getByTestId("passkey-add-password-error")).toHaveAttribute("data-code", "wrong");
  // While the device waits for the person, closing the dialog calls it off, and nothing is stored.
  await answerAtOnce(device, false);
  await dialog.getByTestId("passkey-add-password").fill(person.password);
  const prepared = page.waitForResponse((response) => response.url().endsWith("/api/v1/account/passkey-setups"));
  await dialog.getByTestId("passkey-add-submit").click();
  expect((await prepared).status()).toBe(200);
  await dialog.getByTestId("passkey-add-cancel").click();
  await expect(dialog).toBeHidden();
  await answerAtOnce(device, true);
  await submitPasskey(page, person, "Laptop");
  // The first second factor of the account comes with recovery codes, shown this once.
  await expect(dialog.getByTestId("recovery-code")).toHaveCount(10);
  const recovery = (await dialog.getByTestId("recovery-code").allInnerTexts())[0] ?? "";
  await dialog.getByTestId("recovery-codes-done").click();
  await expect(dialog).toBeHidden();
  await expect(state).toHaveAttribute("data-state", "on");
  await expect(page.getByTestId("passkey-name")).toHaveText(["Laptop"]);
  await expect(page.getByTestId("recovery-codes-state")).toContainText("10");

  // The same device makes no second one for the account.
  await submitPasskey(page, person, "Noch einmal");
  await expect(dialog.getByTestId("passkey-add-problem").locator("[data-problem]")).toHaveAttribute(
    "data-problem",
    "exists",
  );
  await page.keyboard.press("Escape");
  await confirmAlert(page);
  await expect(dialog).toBeHidden();

  // Signing in on this device asks for the passkey after the password.
  guard.allowSignedOut();
  await signOut(page);
  await page.goto("/sign-in");
  await signIn(page, person);
  await expect(page.getByTestId("sign-in-passkey-form")).toBeVisible();
  // Without a connection the attempt waits. Whoever goes back has called it off, also once the connection is there.
  const challenges: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/auth/passkey-challenges")) {
      challenges.push(request.url());
    }
  });
  await page.context().setOffline(true);
  await page.getByTestId("sign-in-passkey-submit").click();
  await page.getByTestId("sign-in-passkey-back").click();
  await expect(page.getByTestId("sign-in-form")).toBeVisible();
  await page.context().setOffline(false);
  await signIn(page, person);
  await page.getByTestId("sign-in-passkey-submit").click();
  await expectShell(page, person);
  expect(challenges).toHaveLength(1);

  // On another device, a recovery code takes its place, once.
  const other = await newSession();
  await other.goto("/sign-in");
  await signIn(other, person);
  await other.getByTestId("sign-in-passkey-other").click();
  await expect(other.getByTestId("sign-in-code-form")).toBeVisible();
  await other.getByTestId("sign-in-code").fill(recovery);
  await other.getByTestId("sign-in-code-submit").click();
  await expectShell(other, person);

  // A copy of the passkey, whose counter falls behind, does not sign in; the password was right.
  await signOut(page);
  await resetCounter(device);
  guard.allowStatus(401, "/auth/sign-in-passkeys");
  await page.goto("/sign-in");
  await signIn(page, person);
  await page.getByTestId("sign-in-passkey-submit").click();
  await expect(page.getByTestId("sign-in-passkey-error")).toHaveAttribute("data-code", "invalid_credentials");
  await expect(page.getByTestId("sign-in-passkey-error")).toContainText("Der Passkey wurde nicht angenommen");
});

test("a passkey next to one-time codes: the person chooses, and without the passkey the code signs in", async ({
  page,
  guard,
}) => {
  const person = newPerson();
  await addAuthenticator(page);
  await signUp(page, person);
  await openProfile(page);
  const authenticator = await setUpOneTimeCodes(page, person);
  await submitPasskey(page, person, "Laptop");
  // The recovery codes the account has stay as they are.
  await expect(page.getByTestId("toast-passkey-added")).toBeVisible();
  await expect(page.getByTestId("passkey-add-dialog")).toBeHidden();
  await expect(page.getByTestId("passkey-name")).toHaveText(["Laptop"]);

  guard.allowSignedOut();
  await signOut(page);
  await page.goto("/sign-in");
  await signIn(page, person);
  // Whoever has both chooses, there and back.
  await page.getByTestId("sign-in-passkey-other").click();
  await expect(page.getByTestId("sign-in-code-form")).toBeVisible();
  await page.getByTestId("sign-in-code-passkey").click();
  await page.getByTestId("sign-in-passkey-submit").click();
  await expectShell(page, person);

  await openProfile(page);
  await page.getByTestId("passkey-remove").click();
  const dialog = page.getByTestId("passkey-remove-dialog");
  // The answer gets lost although the passkey is gone: the settings behind the dialog say so all the same.
  guard.allowConsole(/net::ERR_FAILED/);
  await page.route(/\/api\/v1\/account\/passkeys\/[^/]+$/, async (route) => {
    await route.fetch();
    await route.abort("failed");
  });
  await dialog.getByTestId("passkey-remove-password").fill(person.password);
  await dialog.getByTestId("passkey-remove-submit").click();
  await expect(page.getByTestId("passkeys-state")).toHaveAttribute("data-state", "off");
  await page.keyboard.press("Escape");
  await confirmAlert(page);
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("passkey-list")).toBeHidden();
  // The one-time codes and the recovery codes stay.
  await expect(page.getByTestId("one-time-codes-state")).toHaveAttribute("data-state", "on");
  await expect(page.getByTestId("recovery-codes-state")).toContainText("10");

  await signOut(page);
  await page.goto("/sign-in");
  await signIn(page, person);
  await expect(page.getByTestId("sign-in-code-form")).toBeVisible();
  await expect(page.getByTestId("sign-in-code-passkey")).toBeHidden();
  await page.getByTestId("sign-in-code").fill(await nextOneTimeCode(authenticator));
  await page.getByTestId("sign-in-code-submit").click();
  await expectShell(page, person);
});

test("focus stays with the passkeys when one goes, also where the browser adds none", async ({ page, guard }) => {
  const person = newPerson();
  await addAuthenticator(page);
  await signUp(page, person);
  await openProfile(page);
  const added = page.getByTestId("passkey-add-dialog");
  await submitPasskey(page, person, "Laptop");
  await added.getByTestId("recovery-codes-done").click();
  await expect(added).toBeHidden();

  // Another tab removes it while its button has focus, and the settings load again once the connection is back.
  const { passkeys } = await call<{ passkeys: { id: string }[] }>(page, "GET", "/api/v1/account/security");
  await page.getByTestId("passkey-remove").focus();
  await call(page, "DELETE", `/api/v1/account/passkeys/${passkeys[0]?.id}`, { password: person.password });
  guard.allowConsole(/net::ERR_INTERNET_DISCONNECTED/);
  // What the page has counts as fresh for half a minute.
  await page.clock.setFixedTime(Date.now() + 60_000);
  await page.context().setOffline(true);
  await page.context().setOffline(false);
  await expect(page.getByTestId("passkey-list")).toBeHidden();
  await expect(page.getByTestId("passkey-add")).toBeFocused();

  // In a browser without passkeys the row has no button left: it takes the focus itself.
  await submitPasskey(page, person, "Laptop");
  await added.getByTestId("recovery-codes-done").click();
  await expect(added).toBeHidden();
  await page.addInitScript(() => Reflect.deleteProperty(window, "PublicKeyCredential"));
  await expectLayersClosed(page);
  await page.reload();
  await page.getByTestId("passkey-remove").click();
  const removed = page.getByTestId("passkey-remove-dialog");
  await removed.getByTestId("passkey-remove-password").fill(person.password);
  await removed.getByTestId("passkey-remove-submit").click();
  await expect(removed).toBeHidden();
  await expect(page.getByTestId("passkey-add")).toBeHidden();
  await expect(page.getByTestId("security-passkeys")).toBeFocused();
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
