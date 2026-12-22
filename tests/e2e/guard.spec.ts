import type { Page } from "@playwright/test";
import { test as base, expect } from "./support/fixtures.ts";
import { PageGuard } from "./support/guard.ts";
import { chooseProvider, providerRuns, TRUSTED } from "./support/provider.ts";

// The guard from the fixtures is attached to every test. These tests show with a guard of their own that it reports
// what it should: they trigger the errors themselves, in a browser that only this own guard watches.
interface Watched {
  page: Page;
  guard: PageGuard;
}

const test = base.extend<{ watched: Watched }>({
  watched: async ({ browser, baseURL }, use) => {
    const context = await browser.newContext(baseURL === undefined ? {} : { baseURL });
    const guard = new PageGuard();
    await guard.watch(context);
    await use({ page: await context.newPage(), guard });
    await context.close();
  },
});

// A page of the application that works without sign-in and loads nothing.
const PAGE = "/gibt-es-nicht";

async function openPage(page: Page): Promise<void> {
  await page.goto(PAGE);
  await expect(page.getByTestId("not-found")).toBeVisible();
}

function kinds(guard: PageGuard): string[] {
  return guard
    .unexpected()
    .map((finding) => finding.kind)
    .sort();
}

test("a Content Security Policy violation is caught and cannot be allowed", async ({ watched }) => {
  const { page, guard } = watched;
  await openPage(page);
  expect(guard.unexpected()).toEqual([]);

  // An image from a foreign origin: the policy allows only its own.
  await page.evaluate(() => {
    const image = document.createElement("img");
    image.src = "https://fremd.example/bild.png";
    document.body.append(image);
  });
  await expect.poll(() => kinds(guard)).toContain("csp");
  const violation = guard.unexpected().find((finding) => finding.kind === "csp");
  expect(violation?.text).toContain("img-src");
  expect(violation?.text).toContain("fremd.example");

  guard.allowConsole(/.*/);
  expect(kinds(guard)).toEqual(["csp"]);
});

test("an error in the console and an unhandled exception are caught", async ({ watched }) => {
  const { page, guard } = watched;
  await openPage(page);

  await page.evaluate(() => {
    console.error("e2e-konsole");
    setTimeout(() => {
      throw new Error("e2e-ausnahme");
    }, 0);
  });
  await expect.poll(() => kinds(guard)).toEqual(["console", "pageerror"]);

  // Allowing is targeted: the one message is expected, the other stays an error.
  guard.allowConsole(/e2e-konsole/);
  expect(guard.unexpected().map((finding) => finding.text)).toEqual(["Error: e2e-ausnahme"]);
});

test("an error response from the API is caught until the test expects exactly that one", async ({ watched }) => {
  const { page, guard } = watched;
  await openPage(page);

  // Without sign-in, the API answers with 401.
  expect(await page.evaluate(async () => (await fetch("/api/v1/account")).status)).toBe(401);
  await expect
    .poll(() => guard.unexpected().map((finding) => new URL(finding.url).pathname))
    .toEqual(["/api/v1/account"]);

  // A different status or a different path does not allow the report.
  guard.allowStatus(404, "/api/v1/account");
  guard.allowStatus(401, "/api/v1/spaces");
  expect(guard.unexpected()).toHaveLength(1);
  guard.allowStatus(401, "/api/v1/account");
  expect(guard.unexpected()).toEqual([]);
});

test("the pages of an identity provider are not part of the application and are left out", async ({ watched }) => {
  // Nacho's own sign-in pages are part of the application, and the guard watches them as any other.
  test.skip(!providerRuns, "no identity provider in this installation");
  const { page, guard } = watched;
  guard.allowSignedOut();
  await page.goto("/sign-in");
  await chooseProvider(page, TRUSTED);
  await expect(page).toHaveURL(/\/auth\/realms\/e2e\//);
  await page.evaluate(() => console.error("e2e-anbieter"));

  // The messages arrive in order: once the application's message is there, the provider's would be too.
  await openPage(page);
  await page.evaluate(() => console.error("e2e-anwendung"));
  await expect.poll(() => guard.unexpected().map((finding) => finding.text)).toEqual(["e2e-anwendung"]);
});

test("the test's own guard is attached to every page, including that of a second person", async ({
  page,
  newSession,
  guard,
}) => {
  await openPage(page);
  const second = await newSession();
  await openPage(second);
  await page.evaluate(() => console.error("e2e-erste-seite"));
  await second.evaluate(() => console.error("e2e-zweite-seite"));

  await expect
    .poll(() => guard.unexpected().map((finding) => finding.text))
    .toEqual(["e2e-erste-seite", "e2e-zweite-seite"]);
  // Without this allowance, the test would fail on exactly these two messages.
  guard.allowConsole(/^e2e-(erste|zweite)-seite$/);
});
