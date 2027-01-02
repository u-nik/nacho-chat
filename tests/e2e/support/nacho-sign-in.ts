import { expect, type Page } from "@playwright/test";
import { linkIn, linksTo, mailWithLinkTo } from "./mailbox.ts";
import type { Person } from "./person.ts";

// The pages of the built-in sign-in (docs/specification.md 5.3): pages of the web client, found by their data-testid.
const APP_ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";
// Every link Nacho sends to set a password starts like this; the secret follows in the fragment.
export const CREATE_PASSWORD_LINK = `${APP_ORIGIN}/create-password#`;
export const RESET_PASSWORD_LINK = `${APP_ORIGIN}/reset-password#`;
// The link that confirms a new address of an account.
export const CONFIRM_EMAIL_LINK = `${APP_ORIGIN}/confirm-email#`;
// The link that a sign-in through a provider sends to link it, or to confirm a new address.
export const CONFIRM_IDENTITY_LINK = `${APP_ORIGIN}/confirm-identity#`;

/** Registers the person on Nacho's pages: the address, the link from the email, the password. */
export async function register(page: Page, person: Person): Promise<void> {
  await page.goto("/auth/register");
  await completeRegistration(page, person);
}

/** Waits until the registration is visible. */
export async function expectRegistrationPage(page: Page): Promise<void> {
  await expect(page.getByTestId("register-form")).toBeVisible();
}

/** Fills in and sends the registration the page is on; then the page says to look for the email. */
export async function submitRegistration(
  page: Page,
  person: Person,
  { prefilled = false }: { prefilled?: boolean } = {},
): Promise<void> {
  await expectRegistrationPage(page);
  if (prefilled) {
    await expect(page.getByTestId("register-email")).toHaveValue(person.email);
  } else {
    await page.getByTestId("register-email").fill(person.email);
  }
  // The captcha computes in the browser as soon as the page has loaded; the button waits for its solution.
  await expect(page.getByTestId("register-submit")).toBeEnabled({ timeout: 30_000 });
  // The page then asks for the captcha of "send again". A test that leaves in the middle of that makes WebKit report an
  // error of the page.
  const next = page.waitForResponse((response) => new URL(response.url()).pathname === "/auth/captcha");
  const sent = async () => {
    await page.getByTestId("register-submit").click();
    await expect(page.getByTestId("check-email")).toBeVisible();
  };
  const [answer] = await Promise.all([next, sent()]);
  await answer.finished();
}

/** The registration the page is on, through the link and the password, as `register` goes. */
export async function completeRegistration(
  page: Page,
  person: Person,
  { prefilled = false }: { prefilled?: boolean } = {},
): Promise<void> {
  await submitRegistration(page, person, { prefilled });
  await openPasswordLink(page, person, CREATE_PASSWORD_LINK);
  await setPassword(page, person.password);
}

/** Opens the newest link to a password page in an email to the person. */
export async function openPasswordLink(page: Page, person: Person, prefix: string): Promise<string> {
  const link = linkIn(await mailWithLinkTo(person.email, prefix), prefix);
  await page.goto(link);
  return link;
}

/** Waits for a link to a password page that was not in the mailbox before, and opens it. */
export async function openNewPasswordLink(
  page: Page,
  person: Person,
  prefix: string,
  earlier: string[],
): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        link = (await linksTo(person.email, prefix)).find((candidate) => !earlier.includes(candidate));
        return link;
      },
      { message: "Nacho sends no new link", timeout: 15_000 },
    )
    .toBeDefined();
  await page.goto(link ?? "");
  return link ?? "";
}

/** Sets the password on the page a link led to. */
export async function setPassword(page: Page, password: string): Promise<void> {
  await expect(page.getByTestId("new-password-form")).toBeVisible();
  await page.getByTestId("new-password").fill(password);
  await page.getByTestId("new-password-submit").click();
}

/** Fills in the sign-in page the page is on. */
export async function signIn(page: Page, person: Person): Promise<void> {
  await expectSignInPage(page);
  await page.getByTestId("sign-in-email").fill(person.email);
  await page.getByTestId("sign-in-password").fill(person.password);
  await page.getByTestId("sign-in-submit").click();
}

/** Waits until the sign-in page is visible. */
export async function expectSignInPage(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/sign-in(\?|$)/);
  await expect(page.getByTestId("sign-in-form")).toBeVisible();
}

/** Waits until the sign-in is refused: the address is unknown, the password wrong or the account locked. */
export async function expectSignInRefused(page: Page): Promise<void> {
  await expect(page.getByTestId("sign-in-error")).toHaveAttribute("data-code", "invalid_credentials");
}
