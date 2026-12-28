import type { Page } from "@playwright/test";
import { createSpace, expectInSpace, expectShell, openProfile, railItem, signOut, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";

// The texts of the web client (docs/specification.md 5.12): every language is a chunk of its own, and a browser loads
// only the one it shows.
const CHUNK = /\/assets\/(de|en)-[\w-]{8}\.js$/;
const ENGLISH = /\/assets\/en-[\w-]{8}\.js$/;
const GERMAN = /\/assets\/de-[\w-]{8}\.js$/;
const NOT_LOADED = /dynamically imported module/;

/** Collects the languages whose texts a page asks for. */
function languagesOf(page: Page): Set<string> {
  const languages = new Set<string>();
  page.on("request", (request) => {
    const language = CHUNK.exec(new URL(request.url()).pathname)?.[1];
    if (language !== undefined) {
      languages.add(language);
    }
  });
  return languages;
}

/** Holds the English texts back until the function it returns lets them through. */
async function holdEnglish(page: Page): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(ENGLISH, async (route) => {
    await released;
    await route.continue();
  });
  return release;
}

/** Counts how often the page loads from here on. */
function countDocuments(page: Page): () => number {
  let documents = 0;
  page.on("request", (request) => {
    documents += request.isNavigationRequest() ? 1 : 0;
  });
  return () => documents;
}

/** Chooses English in the profile, which is open, and waits until it is saved. */
async function chooseEnglish(page: Page): Promise<void> {
  const saved = page.waitForResponse(
    (response) => response.request().method() === "PATCH" && new URL(response.url()).pathname === "/api/v1/account",
  );
  await page.getByTestId("profile-locale").selectOption("en");
  await page.getByTestId("profile-save").click();
  expect((await saved).status()).toBe(200);
}

for (const { locale, language } of [
  { locale: "de-DE", language: "de" },
  { locale: "en-GB", language: "en" },
]) {
  test.describe(`a browser in ${locale}`, () => {
    test.use({ locale });

    test("loads the texts of its own language alone", async ({ page }) => {
      const languages = languagesOf(page);
      await signUp(page, newPerson());
      await openProfile(page);
      await expect(page.getByRole("document")).toHaveAttribute("lang", language);
      expect([...languages]).toEqual([language]);
    });
  });
}

test("another language in the profile appears without a reload, as soon as its texts are there", async ({ page }) => {
  await signUp(page, newPerson());
  await openProfile(page);
  const heading = page.getByRole("heading", { level: 1 });
  const documents = countDocuments(page);

  const release = await holdEnglish(page);
  const asked = page.waitForRequest(ENGLISH);
  await chooseEnglish(page);
  await asked;
  // Until then, everything stays in the language before.
  await expect(page.getByTestId("toast-profile-saved")).toHaveText("Profil gespeichert");
  await expect(page.getByTestId("profile-unsaved")).toHaveCount(0);
  await expect(heading).toHaveText("Profil");
  await expect(page.getByRole("document")).toHaveAttribute("lang", "de");

  release();
  // First, because it goes by itself.
  await expect(page.getByTestId("toast-profile-saved")).toHaveText("Profile saved");
  await expect(heading).toHaveText("Profile");
  await expect(page.getByRole("document")).toHaveAttribute("lang", "en");
  expect(documents()).toBe(0);
});

test("no view waits for texts that are on their way", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openProfile(page);
  const release = await holdEnglish(page);
  const asked = page.waitForRequest(ENGLISH);
  await chooseEnglish(page);
  await asked;

  await railItem(page, space.slug).click();
  await expectInSpace(page, space);
  await expect(page.getByRole("document")).toHaveAttribute("lang", "de");

  release();
  await expect(page.getByRole("document")).toHaveAttribute("lang", "en");
});

test("the app never appears in the browser's language first if the profile names another one", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  await chooseEnglish(page);
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();

  const release = await holdEnglish(page);
  const asked = page.waitForRequest(ENGLISH);
  await page.reload({ waitUntil: "commit" });
  await asked;
  await expect(page.getByTestId("pending")).toBeVisible();
  await expect(page.getByTestId("app-shell")).toHaveCount(0);

  release();
  await expectShell(page, person);
  await expect(page.getByRole("document")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Profile");

  // Without the account, its language goes too.
  await signOut(page);
  await expect(page.getByRole("document")).toHaveAttribute("lang", "de");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Du bist abgemeldet");
});

test("texts that cannot be loaded leave the app as it is, and the next view asks for them again", async ({
  page,
  guard,
}) => {
  guard.allowStatus(404, ENGLISH);
  guard.allowConsole(NOT_LOADED);
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openProfile(page);
  await page.route(ENGLISH, (route) => route.fulfill({ status: 404, body: "" }));
  const missing = page.waitForResponse(ENGLISH);
  await chooseEnglish(page);
  await missing;
  // The profile is saved, and nothing says otherwise.
  await expect(page.getByTestId("toast-profile-saved")).toHaveText("Profil gespeichert");
  await expect(page.getByTestId("profile-unsaved")).toHaveCount(0);
  await expect(page.getByRole("document")).toHaveAttribute("lang", "de");

  const again = page.waitForResponse(ENGLISH);
  await railItem(page, space.slug).click();
  expect((await again).status()).toBe(404);
  await expectInSpace(page, space);
  await expect(page.getByRole("document")).toHaveAttribute("lang", "de");

  await page.unroute(ENGLISH);
  await openProfile(page);
  await expect(page.getByRole("document")).toHaveAttribute("lang", "en");
});

test("an app without the texts of the profile's language loads once more by itself, then shows the error", async ({
  page,
  guard,
}) => {
  guard.allowStatus(404, ENGLISH);
  guard.allowConsole(NOT_LOADED);
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  await chooseEnglish(page);
  await expect(page.getByRole("document")).toHaveAttribute("lang", "en");

  await page.route(ENGLISH, (route) => route.fulfill({ status: 404, body: "" }));
  const documents = countDocuments(page);
  await page.reload({ waitUntil: "commit" });
  await expect(page.getByTestId("error-panel")).toBeVisible();
  await expect(page.getByTestId("app-shell")).toHaveCount(0);
  expect(documents()).toBe(2);

  await page.unroute(ENGLISH);
  await page.getByTestId("error-panel").getByRole("button").click();
  await expectShell(page, person);
  await expect(page.getByRole("document")).toHaveAttribute("lang", "en");
});

for (const { storage, loads } of [
  { storage: "works", loads: 2 },
  { storage: "is blocked", loads: 1 },
]) {
  test(`a page without the texts of the browser's language stays empty, and does not load forever if storage ${storage}`, async ({
    page,
    guard,
  }) => {
    guard.allowStatus(404, GERMAN);
    guard.allowConsole(NOT_LOADED);
    if (storage === "is blocked") {
      await page.addInitScript(() => {
        Object.defineProperty(window, "sessionStorage", {
          get: () => {
            throw new DOMException("blocked", "SecurityError");
          },
        });
      });
    }
    await page.route(GERMAN, (route) => route.fulfill({ status: 404, body: "" }));
    const documents = countDocuments(page);
    // The page gives up once the error goes out as one nobody handles.
    const givenUp = page.waitForEvent("pageerror");
    await page.goto("/signed-out", { waitUntil: "commit" });
    await givenUp;
    expect(documents()).toBe(loads);
    await expect(page.locator("#root")).toBeEmpty();
  });
}
