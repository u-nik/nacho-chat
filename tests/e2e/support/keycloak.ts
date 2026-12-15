import { createHmac } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { linkIn, linksTo, mailWithLinkTo } from "./mailbox.ts";
import { unique } from "./unique.ts";

// The pages of Keycloak are not part of the web client and carry no data-testid. Their form fields have fixed
// IDs that themes and extensions rely on; the tests access them only through these, and only in this file.
const AUTH_ORIGIN = process.env.NACHO_E2E_AUTH_ORIGIN ?? "https://auth.nacho.localhost:8443";
const APP_ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";
// Realm and client of the local cluster (.infra/values.yaml).
const REALM = "nacho";
const CLIENT_ID = "nacho-web";
// Every link that Keycloak sends in an email starts like this.
const KEYCLOAK_LINK = `${AUTH_ORIGIN}/`;

export interface Person {
  email: string;
  password: string;
  /** The name the person enters at the first sign-in; unique per person, so that tests find them in lists. */
  name: string;
}

/** A person who does not exist yet. */
export function newPerson(): Person {
  const id = unique();
  return { email: `e2e-${id}@example.com`, password: `nacho-e2e-${id}`, name: `E2E ${id}` };
}

/**
 * Registers the person the way they would do it themselves: enter the address, open the link from the email, set a
 * password. Afterwards they are signed in and back in the application, which first asks for the name.
 */
export async function register(page: Page, person: Person): Promise<void> {
  await page.goto("/auth/register");
  await completeRegistration(page, person);
}

/**
 * Fills in the registration of Keycloak that the page is already on, for example after the link from an invitation.
 * With `prefilled`, the address of the person must already be filled in there.
 */
export async function completeRegistration(
  page: Page,
  person: Person,
  { prefilled = false }: { prefilled?: boolean } = {},
): Promise<void> {
  await submitRegistration(page, person, { prefilled });
  await confirmAddress(page, person);

  // The password comes only after the confirmation: nobody can set one for someone else's address.
  await page.locator("#password-new").fill(person.password);
  await page.locator("#password-confirm").fill(person.password);
  await page.locator("#kc-submit").click();
}

/** Waits until the registration of Keycloak is visible. */
export async function expectRegistrationPage(page: Page): Promise<void> {
  await expect(page.locator("#kc-register-form")).toBeVisible();
}

/**
 * Fills in and submits the registration of Keycloak that the page is already on, as `completeRegistration` does; then
 * Keycloak asks to confirm the address.
 */
export async function submitRegistration(
  page: Page,
  person: Person,
  { prefilled = false }: { prefilled?: boolean } = {},
): Promise<void> {
  await expectRegistrationPage(page);
  if (prefilled) {
    await expect(page.locator("#email")).toHaveValue(person.email);
  } else {
    await page.locator("#email").fill(person.email);
  }
  // The captcha computes in the browser as soon as the page is loaded; the widget creates the field with the
  // solution only afterwards. Without a solution Keycloak rejects the registration.
  await expect(page.locator('#kc-register-form input[name="altcha"]')).toHaveValue(/.+/, { timeout: 30_000 });
  await page.locator("#kc-register-form input[type=submit]").click();
}

/** Keycloak requires the confirmation of the address: opens the link from the email it sends for that. */
export async function confirmAddress(page: Page, person: Person): Promise<void> {
  await expect(page).toHaveURL(/execution=VERIFY_EMAIL/);
  // The mailbox may already hold another email to the address, such as the invitation.
  await openLinkFromKeycloak(page, person);
}

/** Opens the link of Keycloak in the newest email to the person that has one. */
export async function openLinkFromKeycloak(page: Page, person: Person): Promise<void> {
  const mail = await mailWithLinkTo(person.email, KEYCLOAK_LINK);
  await page.goto(linkIn(mail, KEYCLOAK_LINK));
}

/**
 * Waits for the page on which Keycloak asks to confirm the address, and checks that it asks once: its text names the
 * address, and Keycloak's notice above the text, which asks the same, is there but hidden.
 */
export async function expectConfirmationAskedOnce(page: Page, person: Person): Promise<void> {
  await expect(page).toHaveURL(/execution=VERIFY_EMAIL/);
  await expect(page.locator("#kc-page-title")).toBeVisible();
  await expect(page.getByText(person.email)).toBeVisible();
  // The notice has no ID; keycloak.v2 gives the text of every notice this class.
  const notice = page.locator(".kc-feedback-text");
  await expect(notice).toBeAttached();
  await expect(notice).toBeHidden();
}

/** Waits until the field for the address on the open page of Keycloak, sign-in or registration, has this label. */
export async function expectAddressLabel(page: Page, label: string): Promise<void> {
  // The sign-in calls the field username, the registration email.
  await expect(page.locator("#username, #email")).toHaveAccessibleName(label);
}

/** Waits until Keycloak shows its error page with this text. */
export async function expectErrorPage(page: Page, text: string): Promise<void> {
  await expect(page.locator("#kc-error-message")).toContainText(text);
}

/**
 * An authenticator app with a one-time code set up for an account. Keycloak takes each code once, so it remembers the
 * 30 seconds whose code it entered last.
 */
export interface Authenticator {
  secret: string;
  usedPeriod: number;
}

// The realm's one-time codes follow Keycloak's defaults: TOTP (RFC 6238) with HMAC-SHA1, six digits, 30 seconds.
const CODE_PERIOD_MS = 30_000;

function currentPeriod(): number {
  return Math.floor(Date.now() / CODE_PERIOD_MS);
}

/** The code of the secret, which Keycloak shows in base32 (RFC 4648), for the 30 seconds numbered `period`. */
function oneTimeCode(secret: string, period: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret.replaceAll(/[\s=]/g, "").toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  }
  const key: number[] = [];
  for (let start = 0; start + 8 <= bits.length; start += 8) {
    key.push(Number.parseInt(bits.slice(start, start + 8), 2));
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(period));
  const hmac = createHmac("sha1", Buffer.from(key)).update(counter).digest();
  const offset = (hmac.at(-1) ?? 0) & 0xf;
  return ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

/**
 * Sets up a one-time code on the page on which Keycloak asks for one, the step of the sign-in after the password when
 * the account must have one.
 */
export async function setUpOneTimeCode(page: Page): Promise<Authenticator> {
  // The page shows a QR code; the link below it shows the secret as text.
  await page.locator("#mode-manual").click();
  const authenticator = {
    secret: (await page.locator("#kc-totp-secret-key").innerText()).trim(),
    usedPeriod: currentPeriod(),
  };
  await page.locator("#totp").fill(oneTimeCode(authenticator.secret, authenticator.usedPeriod));
  await page.locator("#userLabel").fill("Telefon");
  await page.locator("#saveTOTPBtn").click();
  return authenticator;
}

/**
 * Waits for the theme's page for the one-time code (login-otp.ftl): its own title, the line above the field, and no
 * address with Keycloak's button for starting over; the way back at the foot of the card does that.
 */
export async function expectOneTimeCodePage(page: Page): Promise<void> {
  await expect(page.locator("#kc-page-title")).toHaveText("Einmalcode eingeben");
  await expect(page.locator("#nacho-otp-help")).toHaveText("Gib den Code aus deiner Authenticator-App ein.");
  await expect(page.locator("#otp")).toHaveAccessibleName("Einmalcode");
  await expect(page.locator("#kc-attempted-username")).toBeAttached();
  await expect(page.locator("#kc-attempted-username")).toBeHidden();
}

/** Enters the authenticator's code on the page for the one-time code, once Keycloak takes a new one. */
export async function enterOneTimeCode(page: Page, authenticator: Authenticator): Promise<void> {
  await expect
    .poll(currentPeriod, {
      message: "the next one-time code does not come",
      timeout: CODE_PERIOD_MS + 5_000,
      intervals: [1_000],
    })
    .toBeGreaterThan(authenticator.usedPeriod);
  authenticator.usedPeriod = currentPeriod();
  await page.locator("#otp").fill(oneTimeCode(authenticator.secret, authenticator.usedPeriod));
  await page.locator("#kc-login").click();
}

/** Enters a code that Keycloak refuses: none of those of the periods it accepts around the current one. */
export async function enterWrongOneTimeCode(page: Page, authenticator: Authenticator): Promise<void> {
  const accepted = [-1, 0, 1, 2].map((offset) => oneTimeCode(authenticator.secret, currentPeriod() + offset));
  const wrong = ["000000", "111111", "222222", "333333", "444444"].find((code) => !accepted.includes(code)) ?? "";
  await page.locator("#otp").fill(wrong);
  await page.locator("#kc-login").click();
}

/** Waits until the page for the one-time code shows that Keycloak refused the code, at the field. */
export async function expectOneTimeCodeRefused(page: Page): Promise<void> {
  await expect(page.locator("#input-error-otp")).toBeVisible();
  await expectOneTimeCodePage(page);
}

/** Takes the way back at the foot of the page for the one-time code: Keycloak starts the sign-in over. */
export async function backToSignIn(page: Page): Promise<void> {
  await page.locator("#kc-info").getByRole("link", { name: "« Zurück zur Anmeldung" }).click();
  // The page for the code has a button with the sign-in's ID too; the address field is the sign-in's alone.
  await expect(page.locator("#username")).toBeVisible();
  await expectSignInPage(page);
}

/** Fills in the sign-in page of Keycloak that the page is already on. */
export async function signIn(page: Page, person: Person): Promise<void> {
  await page.locator("#username").fill(person.email);
  await page.locator("#password").fill(person.password);
  await page.locator("#kc-login").click();
}

/**
 * Chooses an external provider (alias) on the sign-in page of Nacho and signs the person in there. Its sign-in page is
 * that of another Keycloak realm with the same fields.
 */
export async function signInThrough(page: Page, alias: string, providerRealm: string, person: Person): Promise<void> {
  await page.locator(`#social-${alias}`).click();
  await expect(page).toHaveURL(new RegExp(`/realms/${providerRealm}/`));
  await signIn(page, person);
}

/**
 * Waits for the question of Keycloak about what should happen with the account that already exists for the address from
 * the provider.
 */
export async function expectAccountExists(page: Page): Promise<void> {
  await expect(page.locator("#linkAccount")).toBeVisible();
}

/**
 * Answers this question with "link" and opens the link that Keycloak then sends to the address of the existing account.
 */
export async function linkExistingAccount(page: Page, person: Person): Promise<void> {
  // The mailbox holds older emails from Keycloak, such as the one from the registration; the new one is wanted.
  const earlier = await linksTo(person.email, KEYCLOAK_LINK);
  await page.locator("#linkAccount").click();
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        link = (await linksTo(person.email, KEYCLOAK_LINK)).find((candidate) => !earlier.includes(candidate));
        return link;
      },
      { message: "Keycloak sends no link for linking the account", timeout: 15_000 },
    )
    .toBeDefined();
  await page.goto(link ?? "");
}

/**
 * Signs the person out at Keycloak, bypassing Nacho: the way the account console of Keycloak or an admin does it.
 * Keycloak asks for confirmation and then shows its own page.
 */
export async function signOutAtKeycloak(page: Page): Promise<void> {
  await page.goto(`${AUTH_ORIGIN}/realms/${REALM}/protocol/openid-connect/logout`);
  await page.locator("#kc-logout").click();
  await expect(page.locator("#kc-logout")).toBeHidden();
}

/** Waits until Keycloak refuses the sign-in: it does not know the address, or not with this password. */
export async function expectSignInRefused(page: Page): Promise<void> {
  await expect(page.locator("#input-error-username")).toBeVisible();
  await expect(page.locator("#kc-login")).toBeVisible();
}

/** Waits until the sign-in page of Keycloak is visible. */
export async function expectSignInPage(page: Page): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`^${AUTH_ORIGIN.replaceAll(".", "\\.")}/`));
  await expect(page.locator("#kc-login")).toBeVisible();
}

/**
 * Waits until Keycloak has ended the session of this browser. After signing out a job does that, so shortly afterwards
 * and not at the same moment. The probe uses `prompt=none`: Keycloak then shows no page but responds with
 * `login_required` when there is no session.
 */
export async function expectSignedOutAtKeycloak(page: Page): Promise<void> {
  const probe = new URL(`${AUTH_ORIGIN}/realms/${REALM}/protocol/openid-connect/auth`);
  probe.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: `${APP_ORIGIN}/auth/callback`,
    response_type: "code",
    scope: "openid",
    prompt: "none",
    // The client requires PKCE; nothing is redeemed here.
    code_challenge: "e2e-probe-e2e-probe-e2e-probe-e2e-probe-e2e",
    code_challenge_method: "S256",
  }).toString();

  await expect
    .poll(
      async () => {
        const response = await page.request.get(probe.toString(), { maxRedirects: 0 });
        const location = response.headers().location;
        return location ? new URL(location).searchParams.get("error") : `HTTP ${response.status()}`;
      },
      { message: "Keycloak keeps the session after signing out", timeout: 30_000 },
    )
    .toBe("login_required");
}

/**
 * Waits until Keycloak refuses a sign-in through a provider because no account exists for its address and the
 * installation creates none (registration off).
 */
export async function expectNoAccountForProvider(page: Page, person: Person): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`^${AUTH_ORIGIN.replaceAll(".", "\\.")}/`));
  await expect(page.locator("#kc-error-message")).toContainText(person.email);
}
