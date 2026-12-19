import { createHash, randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { expectShell, signOut, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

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

// The link with which the browser opens the app, after the person confirmed.
async function appLink(page: Page, challenge: string, state: string): Promise<URL> {
  await confirmation(page, challenge, state);
  await page.getByTestId("app-sign-in-confirm").click();
  const open = page.getByTestId("app-sign-in-open");
  await expect(open).toBeVisible();
  return new URL((await open.getAttribute("href")) ?? "");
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
  const code = link.searchParams.get("code") ?? "";

  const app = await newSession();
  expect(await redeem(app, code, verifier)).toBe(200);
  await app.goto("/");
  await expectShell(app, person);

  // The code holds once.
  const other = await newSession();
  expect(await redeem(other, code, verifier)).toBe(400);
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
  // Both sessions belong to one sign-in at Keycloak: Nacho ends it there, and Keycloak's report through the back
  // channel ends the browser's session as well.
  await expect(page.getByTestId("signed-out")).toBeVisible();
});

test("a browser without a session signs in first", async ({ page, guard }) => {
  guard.allowSignedOut();
  const { challenge } = secretAndChallenge();
  const state = newState();
  await page.goto(`/app-sign-in?${new URLSearchParams({ challenge, state })}`);
  const signIn = page.getByTestId("app-sign-in-signed-out");
  await expect(signIn).toBeVisible();
  await expect(page.getByTestId("app-sign-in-confirm")).toHaveCount(0);
});

test("a sign-in that no app can have started is not confirmed", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await page.goto("/app-sign-in?challenge=short&state=x");
  await expect(page.getByTestId("app-sign-in-invalid")).toBeVisible();
  await expect(page.getByTestId("app-sign-in-confirm")).toHaveCount(0);
});
