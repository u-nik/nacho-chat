import type { Page } from "@playwright/test";
import {
  createSpace,
  expectInSpace,
  expectShell,
  openProfile,
  openView,
  railItem,
  type SpaceView,
  signOut,
  signUp,
  spacePath,
} from "./support/app.ts";
import { createChannel, sendMessage } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectSignInPage, newPerson } from "./support/sign-in.ts";
import { unique } from "./support/unique.ts";

// The texts of the web client (docs/specification.md 5.12): every language is a chunk of its own, and a browser loads
// only the one it shows.
const CHUNK = /\/assets\/(de|en|fr)-[\w-]{8}\.js$/;
const ENGLISH = /\/assets\/en-[\w-]{8}\.js$/;
const GERMAN = /\/assets\/de-[\w-]{8}\.js$/;
const CHANNEL_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/channels$/;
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

const VIEWS: SpaceView[] = [
  "channels",
  "members",
  "groups",
  "invitations",
  "roles",
  "integrations",
  "workflows",
  "emoji",
  "settings",
  "notifications",
  "search",
  "audit-log",
  "imports",
];

/** The buttons and links that leave the window, are too small for their text, or lie over the text before them. */
function cutOff(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const textBefore = (element: Element): DOMRect[] => {
      const before = element.previousElementSibling;
      if (before === null || before.matches(".sr-only")) {
        return [];
      }
      const range = document.createRange();
      range.selectNodeContents(before);
      return [...range.getClientRects()];
    };
    return [...document.querySelectorAll<HTMLElement>("button, a")]
      .filter((element) => element.checkVisibility() && element.closest(".sr-only, [aria-hidden=true]") === null)
      .filter((element) => {
        const box = element.getBoundingClientRect();
        const covers = textBefore(element).some(
          (text) =>
            text.left < box.right - 1 &&
            text.right > box.left + 1 &&
            text.top < box.bottom - 1 &&
            text.bottom > box.top + 1,
        );
        const leaves = box.left < -0.5 || box.right > document.documentElement.clientWidth + 0.5;
        const overflows =
          getComputedStyle(element).display !== "inline" && element.scrollWidth > element.clientWidth + 1;
        return leaves || overflows || covers;
      })
      .map((element) => `${element.dataset.testid ?? element.tagName}: ${element.textContent}`);
  });
}

for (const { locale, language } of [
  { locale: "de-DE", language: "de" },
  { locale: "en-GB", language: "en" },
  { locale: "fr-CA", language: "fr" },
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

test.describe("a browser in French", () => {
  test.use({ locale: "fr-FR" });

  test("signs in and works in French without choosing it anywhere", async ({ page, guard }) => {
    guard.allowSignedOut();
    const heading = page.getByRole("heading", { level: 1 });
    await page.goto("/");
    await expectSignInPage(page);
    await expect(page.getByRole("document")).toHaveAttribute("lang", "fr");
    await expect(heading).toHaveText("Se connecter");

    const person = newPerson();
    await signUp(page, person);
    await expect(heading).toHaveText(`Bienvenue, ${person.name}`);
    const space = await createSpace(page);
    await expect(page.getByRole("document")).toHaveAttribute("lang", "fr");
    // The server names the first channel in the language of the request.
    await expect(page.getByTestId("conversation-name")).toHaveText("général");

    // The days in the history begin a line: French writes them small elsewhere.
    await sendMessage(page, "Bonjour");
    await expect(page.getByTestId("day-divider")).toHaveText("Aujourd’hui");

    await openProfile(page);
    const languages = page.getByTestId("profile-locale");
    await expect(languages).toHaveValue("auto");
    await expect(languages.getByRole("option")).toHaveText(["Comme le navigateur", "Deutsch", "English", "Français"]);
    await railItem(page, space.slug).click();
    await expectInSpace(page, space);
  });

  test("counts with the singular for 0 and 1, and separates thousands", async ({ page }) => {
    await signUp(page, newPerson());
    const space = await createSpace(page);
    for (const name of ["deux", "trois", "quatre"]) {
      await createChannel(page, space, `${name}-${unique()}`);
    }
    const counts = [0, 1, 2, 1000];
    await page.route(
      (url) => CHANNEL_LIST_PATH.test(url.pathname),
      async (route) => {
        const response = await route.fetch();
        const list = (await response.json()) as { items: { memberCount: number }[] };
        const items = list.items.map((channel, index) => ({ ...channel, memberCount: counts[index] ?? 0 }));
        await route.fulfill({ response, json: { ...list, items } });
      },
    );
    await openView(page, "channels");
    await expect(page.getByTestId("channel-row-members")).toHaveText([
      "0 membre",
      "1 membre",
      "2 membres",
      "1 000 membres",
    ]);
  });

  test("cuts no button off in a window of 320 px", async ({ page, guard }) => {
    guard.allowSignedOut();
    test.slow();
    const narrow = { width: 320, height: 640 };
    const wide = page.viewportSize() ?? { width: 1280, height: 720 };
    await page.setViewportSize(narrow);
    await page.goto("/");
    await expectSignInPage(page);
    await expect.poll(() => cutOff(page)).toEqual([]);
    await page.goto("/auth/register");
    // The captcha brings texts of its own.
    await expect(page.getByTestId("captcha")).toContainText("Protégé par ALTCHA");
    await expect.poll(() => cutOff(page)).toEqual([]);

    await page.setViewportSize(wide);
    await signUp(page, newPerson());
    const space = await createSpace(page);
    await sendMessage(page, "Bonjour");
    await page.setViewportSize(narrow);
    await expect.poll(() => cutOff(page)).toEqual([]);
    for (const view of VIEWS) {
      await page.goto(spacePath(space.slug, view));
      await expect(page.getByTestId(view)).toBeVisible();
      // What the view shows is there, not only the view.
      await page.waitForLoadState("networkidle");
      await expect.poll(() => cutOff(page), { message: view }).toEqual([]);
    }
    await page.goto("/account");
    await expect(page.getByTestId("account-deletion")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect.poll(() => cutOff(page)).toEqual([]);
  });
});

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
