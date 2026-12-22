import { apiError, expectShell, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectSignInPage, newPerson } from "./support/sign-in.ts";

test("registration with a confirmed email address leads into the application", { tag: "@stores" }, async ({ page }) => {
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

test("an answer of an identity provider without a started sign-in shows the error page", async ({ page }) => {
  await page.goto("/auth/callback/keycloak?state=unbekannt&code=unbekannt");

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
