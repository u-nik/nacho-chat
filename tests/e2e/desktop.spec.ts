import { createHash, randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { expectShell, signOut, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { builtInSignIn, newPerson, signIn } from "./support/sign-in.ts";

// The browser's half of the desktop app's sign-in (docs/specification.md 5.3). The app sends the system browser to
// /auth/app with the SHA-256 of a secret; the person confirms there, and the browser hands the app a code. The app
// redeems the code with the secret itself and puts the session's cookie into its web view. A second browser context
// plays the app: its requests are the app's own, and its page is the app's web view.

function secretAndChallenge(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function newState(): string {
  return randomBytes(24).toString("base64url");
}

// The signed-in browser at the start of the app's sign-in: the page that asks before anything reaches the app.
async function confirmation(page: Page, challenge: string, state: string): Promise<void> {
  await page.goto(`/auth/app?${new URLSearchParams({ challenge, state })}`);
  await expect(page).toHaveURL(/\/app-sign-in\?/);
  await expect(page.getByTestId("app-sign-in-account")).toBeVisible();
}

interface Answer {
  status: number;
  link: URL;
}

// What the browser does when the person confirms: it sends the page's form, and api's answer leads it into the app
// with a link nacho://, which no browser of the test can open. The test reads the answer on its way to the page.
async function confirm(page: Page, button: "app-sign-in-confirm" | "app-sign-in-open"): Promise<Answer> {
  return answerTo(page, () => page.getByTestId(button).click());
}

// The answer to the form that send makes the browser send.
async function answerTo(page: Page, send: () => Promise<void>): Promise<Answer> {
  let answered: (answer: Answer) => void = () => {};
  const answer = new Promise<Answer>((resolve) => {
    answered = resolve;
  });
  await page.route(
    "**/auth/app/confirm",
    async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      answered({ status: response.status(), link: new URL(response.headers().location ?? "", page.url()) });
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await send();
  return answer;
}

// The link with which the browser opens the app, after the person confirmed.
async function appLink(page: Page, challenge: string, state: string): Promise<URL> {
  await confirmation(page, challenge, state);
  const { status, link } = await confirm(page, "app-sign-in-confirm");
  expect(status).toBe(303);
  await expect(page.getByTestId("app-sign-in-done")).toBeVisible();
  return link;
}

// What the app does with the code: redeem it with the secret, then put the cookie of the answer into its web view.
async function redeem(app: Page, code: string, verifier: string): Promise<number> {
  const response = await app.request.post("/auth/app/session", { form: { code, verifier } });
  if (!response.ok()) {
    return response.status();
  }
  expect(response.headers()["set-cookie"], "the answer sets no cookie").toBeUndefined();
  expect(response.headers()["cache-control"]).toBe("no-store");
  const { cookie } = (await response.json()) as { cookie: string };
  const [pair = ""] = cookie.split(";");
  const name = pair.slice(0, pair.indexOf("="));
  const value = pair.slice(pair.indexOf("=") + 1);
  await app.context().addCookies([
    { name, value, url: new URL("/", response.url()).toString(), secure: true, httpOnly: true, sameSite: "Lax" },
  ]);
  return response.status();
}

test("the browser asks before it hands the desktop app a session of its own", async ({ page, newSession }) => {
  const person = newPerson();
  await signUp(page, person);
  const { verifier, challenge } = secretAndChallenge();
  const state = newState();

  await confirmation(page, challenge, state);
  await expect(page.getByTestId("app-sign-in-account")).toContainText(person.email);
  await expect(page.getByTestId("app-sign-in-open")).toHaveCount(0);

  const link = await appLink(page, challenge, state);
  expect(link.protocol).toBe("nacho:");
  expect(link.host).toBe(new URL(page.url()).host);
  expect(link.pathname).toBe("/auth/app/session");
  expect(link.searchParams.get("state")).toBe(state);

  // The page stays, says what happens next and keeps the focus on its button, which sends the form once more.
  const open = page.getByTestId("app-sign-in-open");
  await expect(open).toBeFocused();
  await expect(page.getByRole("status").getByTestId("app-sign-in-done")).toBeVisible();
  const again = await confirm(page, "app-sign-in-open");
  expect(again.status).toBe(303);
  const code = again.link.searchParams.get("code") ?? "";
  expect(code).not.toBe(link.searchParams.get("code"));

  const app = await newSession();
  // The new code replaced the first.
  expect(await redeem(app, link.searchParams.get("code") ?? "", verifier)).toBe(400);
  expect(await redeem(app, code, verifier)).toBe(200);
  await app.goto("/");
  await expectShell(app, person);

  // The code holds once.
  const other = await newSession();
  expect(await redeem(other, code, verifier)).toBe(400);
});

test("a confirmation for another account than the session's asks again", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const { challenge } = secretAndChallenge();
  const state = newState();
  await confirmation(page, challenge, state);
  // As if another person had signed in in this browser after the page named the first one. The form goes off by
  // submit(), which fires no submit event: React would otherwise render the page once more and set the field back
  // before the browser reads it.
  const { status, link } = await answerTo(page, () =>
    page.locator('form[action="/auth/app/confirm"]').evaluate((form: HTMLFormElement) => {
      const account = form.elements.namedItem("account") as HTMLInputElement;
      account.value = "0193a5b4-0000-7000-8000-000000000001";
      form.submit();
    }),
  );
  expect(status).toBe(303);
  expect(link.protocol).toBe("https:");
  expect(link.pathname).toBe("/app-sign-in");
  await expect(page.getByTestId("app-sign-in-changed")).toBeVisible();
  await expect(page.getByTestId("app-sign-in-account")).toContainText(person.email);
});

test("a confirmation after the session has ended offers the sign-in, then asks again", async ({ page, guard }) => {
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);
  const { challenge } = secretAndChallenge();
  const state = newState();
  await confirmation(page, challenge, state);
  // The session ends while the page asks; Keycloak's own session stays, as when api's session ran out. Without
  // Keycloak nothing stays, and the person signs in again on Nacho's page.
  await page.context().clearCookies({ name: "__Host-nacho-session" });

  const { status, link } = await confirm(page, "app-sign-in-confirm");
  // Back to the page on the same origin: a redirect of the form to Keycloak would be stopped by form-action.
  expect(status).toBe(303);
  expect(link.origin).toBe(new URL(page.url()).origin);
  expect(link.pathname).toBe("/app-sign-in");
  await expect(page.getByTestId("app-sign-in-signed-out")).toBeVisible();

  await page.locator(`a[href="/auth/app?${new URLSearchParams({ challenge, state })}"]`).click();
  if (builtInSignIn) {
    await signIn(page, person);
  }
  await expect(page).toHaveURL(/\/app-sign-in\?/);
  await expect(page.getByTestId("app-sign-in-account")).toContainText(person.email);
  await expect(page.getByTestId("app-sign-in-confirm")).toBeVisible();
});

test("without the secret the code is worth nothing, and a browser is signed in by no link", async ({
  page,
  newSession,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const { verifier, challenge } = secretAndChallenge();
  const code = (await appLink(page, challenge, newState())).searchParams.get("code") ?? "";

  const stranger = await newSession();
  // A browser sent to the exchange by a link: only a POST redeems, so it gets the web client's page and no session.
  const sent = await stranger.request.get(`/auth/app/session?${new URLSearchParams({ code, verifier })}`);
  expect(sent.headers()["set-cookie"]).toBeUndefined();
  expect((await stranger.context().cookies()).map((cookie) => cookie.name)).not.toContain("__Host-nacho-session");
  expect(await redeem(stranger, code, secretAndChallenge().verifier)).toBe(400);
  // The wrong secret used the code up.
  expect(await redeem(stranger, code, verifier)).toBe(400);
});

test("signing out in the app signs the browser out as well", { tag: "@keycloak" }, async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowSignedOut();
  const person = newPerson();
  await signUp(page, person);
  const { verifier, challenge } = secretAndChallenge();
  const code = (await appLink(page, challenge, newState())).searchParams.get("code") ?? "";
  const app = await newSession();
  expect(await redeem(app, code, verifier)).toBe(200);
  await app.goto("/");
  await page.goto("/");
  await expectShell(page, person);
  await expectShell(app, person);

  await signOut(app);
  // Both sessions belong to one sign-in: signing out ends its copies as well (docs/specification.md 5.3), and where
  // Keycloak runs, its report through the back channel would too.
  await expect(page.getByTestId("signed-out")).toBeVisible();
});

test("a browser without a session signs in first", async ({ page, guard }) => {
  guard.allowSignedOut();
  const { challenge } = secretAndChallenge();
  const state = newState();
  await page.goto(`/app-sign-in?${new URLSearchParams({ challenge, state })}`);
  const offer = page.getByTestId("app-sign-in-signed-out");
  await expect(offer).toBeVisible();
  await expect(page.getByTestId("app-sign-in-confirm")).toHaveCount(0);
});

test("a sign-in that no app can have started is not confirmed", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await page.goto("/app-sign-in?challenge=short&state=x");
  await expect(page.getByTestId("app-sign-in-invalid")).toBeVisible();
  await expect(page.getByTestId("app-sign-in-confirm")).toHaveCount(0);
});

test("the page names what went wrong, keeps the focus while it tries again, and Cancel stays in the browser", async ({
  page,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const { challenge } = secretAndChallenge();
  guard.allowStatus(400, "/api/v1/account");
  let failing = true;
  await page.route("**/api/v1/account", (route) =>
    failing
      ? route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ code: "invalid_request", error: "vom Test", requestId: "e2e-test" }),
        })
      : route.fallback(),
  );
  await page.goto(`/app-sign-in?${new URLSearchParams({ challenge, state: newState() })}`);
  const retry = page.getByTestId("app-sign-in-error").getByRole("button");
  await expect(retry).toBeVisible();
  await expect(page.getByTestId("app-sign-in-confirm")).toHaveCount(0);

  failing = false;
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("app-sign-in-account")).toContainText(person.email);
  // The retry button went with the error; the focus stays in the card, on what is there now.
  await expect(page.getByTestId("app-sign-in-confirm")).toBeFocused();

  await page.getByTestId("app-sign-in-cancel").click();
  await expectShell(page, person);
});
