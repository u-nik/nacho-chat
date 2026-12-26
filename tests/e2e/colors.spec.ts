import type { Locator, Page } from "@playwright/test";
import {
  apiError,
  createSpace,
  expectInSpace,
  expectLayersClosed,
  expectShell,
  openProfile,
  openSpaceMenu,
  openView,
  ownMemberRow,
  railItem,
  signOut,
  signUp,
} from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectSignInPage, newPerson, signIn } from "./support/sign-in.ts";

// Colors of one's own per Space, and light or dark for the account (docs/specification.md 3.16).

// The preset "Plum" (apps/web/src/constants/themes.ts) and a share code of four other colors.
const PLUM = { navigation: "#3b1a3e", selected: "#6a3a6e", accent: "#d9822b", background: "#ffffff" };
const SHARED = "#123456,#2a4d6f,#e07a5f,#f4f1de";
// Nacho's own page background, light and dark (index.html, theme-color).
const NACHO_LIGHT = "#fcfaf6";
const NACHO_DARK = "#15120f";

/**
 * How far the background of the element is from the color, in the largest step of one channel. The browser gives
 * Nacho's own colors as `lab()`; a pixel of a canvas turns any of them into sRGB.
 */
function distanceOf(element: Locator, hex: string): Promise<number> {
  return element.evaluate((node, wanted) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (context === null) {
      return Number.POSITIVE_INFINITY;
    }
    context.fillStyle = getComputedStyle(node).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    const drawn = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const expected = [1, 3, 5].map((start) => Number.parseInt(wanted.slice(start, start + 2), 16));
    return Math.max(...drawn.map((value, index) => Math.abs(value - (expected[index] ?? 0))));
  }, hex);
}

async function expectBackground(element: Locator, hex: string): Promise<void> {
  await expect.poll(() => distanceOf(element, hex)).toBeLessThanOrEqual(2);
}

/** What the shell has set on <html> for the navigation; empty in Nacho's own theme. */
function navToken(page: Page): Promise<string> {
  return page.evaluate(() => document.documentElement.style.getPropertyValue("--nav"));
}

function themeColors(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('meta[name="theme-color"]')].map((meta) => meta.getAttribute("content") ?? ""),
  );
}

/** Opens "Your profile in this space" from the person's own row in the member list. */
async function openOwnProfile(page: Page): Promise<void> {
  await openView(page, "members");
  await ownMemberRow(page).getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  await expect(page.getByTestId("display-name-dialog")).toBeVisible();
}

function tile(page: Page, preset: string): Locator {
  return page.locator(`[data-testid="space-colors-tile"][data-preset="${preset}"]`);
}

function savedColors(page: Page): Promise<unknown> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      /^\/api\/v1\/spaces\/[^/]+\/members\/[^/]+$/.test(new URL(response.url()).pathname) &&
      response.ok(),
  );
}

/** The shell under the rail and the sidebar: its color below the glow is the navigation's. */
function shell(page: Page): Locator {
  return page.getByTestId("app-shell");
}

async function expectColors(page: Page, navigation: string): Promise<void> {
  await expect.poll(() => navToken(page)).toBe(navigation);
  await expectBackground(shell(page), navigation);
  expect(await themeColors(page)).toEqual([navigation, navigation]);
}

async function expectNachoColors(page: Page): Promise<void> {
  await expect.poll(() => navToken(page)).toBe("");
  await expectBackground(shell(page), NACHO_LIGHT);
  await expect(page.locator("html")).not.toHaveAttribute("data-nav-theme", /.+/);
  expect(await themeColors(page)).toEqual([NACHO_LIGHT, NACHO_DARK]);
}

test("a preset colors its Space only, also after reloading", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const other = await createSpace(page);
  const space = await createSpace(page);
  await expectNachoColors(page);

  await openOwnProfile(page);
  const colors = page.getByTestId("space-colors");
  await expect(colors).toHaveAttribute("data-current", "nacho");
  await expect(tile(page, "nacho")).toHaveAttribute("aria-pressed", "true");
  const saved = savedColors(page);
  await tile(page, "plum").click();
  await saved;
  await expect(tile(page, "plum")).toHaveAttribute("aria-pressed", "true");
  await expect(colors).toHaveAttribute("data-current", "plum");
  // The dialog keeps the colors of the content; the navigation behind it takes Plum's.
  await expectColors(page, PLUM.navigation);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("data-nav-theme", "dark");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
  await expectLayersClosed(page);

  // Before the app has started, the script in <head> applies what the device kept: no default colors in between.
  await page.reload({ waitUntil: "commit" });
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--nav") !== "");
  expect(await navToken(page)).toBe(PLUM.navigation);
  await expectInSpace(page, space);
  await expectColors(page, PLUM.navigation);

  // The other Space keeps Nacho's colors, and switching back needs no request.
  await railItem(page, other.slug).click();
  await expectInSpace(page, other);
  await expectNachoColors(page);
  await railItem(page, space.slug).click();
  await expectInSpace(page, space);
  await expectColors(page, PLUM.navigation);

  // The Space menu leads to the colors as well, with focus on the tile in use; "Nacho" takes them away again.
  await openSpaceMenu(page);
  await page.getByTestId("space-colors-link").click();
  await expect(page.getByTestId("display-name-dialog")).toBeVisible();
  await expect(tile(page, "plum")).toBeFocused();
  const back = savedColors(page);
  await tile(page, "nacho").click();
  await back;
  await expectNachoColors(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
  // Focus goes back to the Space menu's button: the entry went with its menu.
  await expect(page.getByTestId("space-menu")).toBeFocused();
  // The address kept no trace of the dialog: back leads to the view the person came from.
  await expectLayersClosed(page);
  await expect(page).toHaveURL(new RegExp(`/s/${space.slug}/members$`));
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/s/${space.slug}/c/`));
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
});

test("in a narrow window, closing the colors leads focus to the button of the drawer they were opened from", async ({
  page,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await page.setViewportSize({ width: 390, height: 800 });
  const button = page.getByTestId("navigation-open").filter({ visible: true });
  // From the channel, and once more from the member list, where the dialog has nothing left to load.
  for (let round = 0; round < 2; round += 1) {
    await button.click();
    await expect(page.getByTestId("navigation-drawer")).toBeVisible();
    await openSpaceMenu(page);
    await page.getByTestId("space-colors-link").click();
    await expect(tile(page, "nacho")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("display-name-dialog")).toBeHidden();
    await expect(button).toBeFocused();
    await expectLayersClosed(page);
  }
});

test("another browser of the same account takes new colors without reloading", async ({ page, newSession, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);

  guard.allowSignedOut();
  const elsewhere = await newSession();
  await elsewhere.goto("/");
  await expectSignInPage(elsewhere);
  await signIn(elsewhere, person);
  await expectShell(elsewhere, person);
  await railItem(elsewhere, space.slug).click();
  await expectInSpace(elsewhere, space);
  await expectNachoColors(elsewhere);

  await openOwnProfile(page);
  const saved = savedColors(page);
  await tile(page, "plum").click();
  await saved;
  await expectColors(page, PLUM.navigation);
  // memberships.changed reaches the other browser, which loads its Spaces again.
  await expectColors(elsewhere, PLUM.navigation);
});

test("custom colors: a pasted share code applies, and the dialog works with the keyboard alone", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await createSpace(page);
  await openOwnProfile(page);

  const custom = page.getByTestId("space-colors-custom");
  await custom.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByTestId("custom-colors-dialog");
  await expect(dialog).toBeVisible();
  // Escape reaches it, not the profile below, once it has taken focus: then it is the topmost layer.
  await expect.poll(() => dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  // It starts from Nacho's own colors while the Space has none, and says that text stays readable.
  await expect(page.getByTestId("custom-color-navigation")).toHaveValue(NACHO_LIGHT);
  await expect(page.getByTestId("custom-colors-readable")).toBeVisible();

  // Escape closes the dialog, and focus goes back to the tile.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("display-name-dialog")).toBeVisible();
  await expect(custom).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  // From the first field to the share code: a picker and a hex field per color.
  const code = page.getByTestId("custom-colors-code");
  for (let step = 0; step < 12 && !(await code.evaluate((node) => node === document.activeElement)); step++) {
    await page.keyboard.press("Tab");
  }
  await expect(code).toBeFocused();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(SHARED.toUpperCase().replaceAll(",", ", "));
  await expect(page.getByTestId("custom-color-navigation")).toHaveValue("#123456");
  await expect(page.getByTestId("custom-color-background")).toHaveValue("#f4f1de");
  // A code that does not read saves nothing and says so.
  let saves = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH" && /\/members\/[^/]+$/.test(new URL(request.url()).pathname)) {
      saves++;
    }
  });
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText("#123456,#2a4d6f,#e07a5f");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("custom-colors-code-error")).toBeVisible();
  await expect(dialog).toBeVisible();
  expect(saves).toBe(0);
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(SHARED);
  await expect(page.getByTestId("custom-colors-code-error")).toHaveCount(0);
  // A field that is not a color says so once saving is attempted.
  await page.getByTestId("custom-color-accent").fill("#e07a5");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("custom-color-accent-error")).toBeVisible();
  await page.getByTestId("custom-color-accent").fill("#E07A5F");
  await expect(page.getByTestId("custom-color-accent-error")).toHaveCount(0);
  await expect(code).toHaveValue(SHARED);

  const saved = savedColors(page);
  await page.keyboard.press("Enter");
  await saved;
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("space-colors")).toHaveAttribute("data-current", "custom");
  await expectColors(page, "#123456");

  // The dialog opens again with the colors of the Space, and its code is the one that was pasted.
  await custom.click();
  await expect(code).toHaveValue(SHARED);
});

test("Dark in the profile applies outside a Space, on every page", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  const html = page.locator("html");
  await expect(html).not.toHaveAttribute("data-theme", /.+/);
  const scheme = (value: string) => page.locator(`[data-testid="color-scheme"][data-scheme="${value}"]`);
  await expect(scheme("system")).toHaveAttribute("aria-pressed", "true");

  // A name being typed in the profile form above stays, and saving the scheme is no conflict for it.
  const renamed = `${person.name} neu`;
  await page.getByTestId("profile-name").fill(renamed);
  await scheme("dark").click();
  await expect(scheme("dark")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("profile-name")).toHaveValue(renamed);
  await expect(page.getByTestId("conflict-notice")).toHaveCount(0);
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expectBackground(page.locator("body"), NACHO_DARK);
  expect(await themeColors(page)).toEqual([NACHO_DARK, NACHO_DARK]);

  await page.reload();
  await expectShell(page, { ...person, name: renamed });
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(scheme("dark")).toHaveAttribute("aria-pressed", "true");

  // A Space without colors of its own takes the account's scheme as well.
  await createSpace(page);
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expectBackground(shell(page), NACHO_DARK);

  await openProfile(page);
  await scheme("system").click();
  await expect(scheme("system")).toHaveAttribute("aria-pressed", "true");
  await expect(html).not.toHaveAttribute("data-theme", /.+/);
  expect(await themeColors(page)).toEqual([NACHO_LIGHT, NACHO_DARK]);
});

test("leaving the signed-in pages takes the colors away, and the way to them says when it fails", async ({
  page,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);

  // The header's way to the colors needs the person's own member: if it does not load, the list says so. The sidebar
  // asks for it as well, for the status, and shows none without it.
  const own = /^\/api\/v1\/spaces\/[^/]+\/members\/[^/]+$/;
  guard.allowStatus(403, own);
  await page.route(
    (url) => own.test(url.pathname),
    (route) => (route.request().method() === "GET" ? route.fulfill(apiError(403, "forbidden")) : route.fallback()),
  );
  await createSpace(page);
  await openSpaceMenu(page);
  await page.getByTestId("space-colors-link").click();
  await expect(page.getByTestId("own-member-error")).toBeVisible();
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
  await page.unrouteAll();

  await openOwnProfile(page);
  const saved = savedColors(page);
  await tile(page, "plum").click();
  await saved;
  await expectColors(page, PLUM.navigation);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
  await expectLayersClosed(page);

  // Signing out leads to a page outside the shell, in Nacho's own colors.
  guard.allowSignedOut();
  await signOut(page);
  await expect.poll(() => navToken(page)).toBe("");
  await expect(page.locator("html")).not.toHaveAttribute("data-nav-theme", /.+/);
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /.+/);
  expect(await themeColors(page)).toEqual([NACHO_LIGHT, NACHO_DARK]);
});
