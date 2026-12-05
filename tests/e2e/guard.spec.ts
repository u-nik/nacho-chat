import type { Page } from "@playwright/test";
import { test as base, expect } from "./support/fixtures.ts";
import { PageGuard } from "./support/guard.ts";
import { expectSignInPage } from "./support/keycloak.ts";

// Der Wächter aus den Fixtures hängt an jedem Test. Diese Tests zeigen an einem eigenen, dass er meldet, was er soll:
// Sie lösen die Fehler selbst aus, in einem Browser, den nur dieser eigene Wächter beobachtet.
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

// Eine Seite der Anwendung, die ohne Anmeldung steht und nichts lädt.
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

test("eine Verletzung der Content-Security-Policy fällt auf und lässt sich nicht freigeben", async ({ watched }) => {
  const { page, guard } = watched;
  await openPage(page);
  expect(guard.unexpected()).toEqual([]);

  // Ein Bild von einer fremden Origin: Die Policy erlaubt nur die eigene.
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

test("ein Fehler in der Konsole und eine unbehandelte Ausnahme fallen auf", async ({ watched }) => {
  const { page, guard } = watched;
  await openPage(page);

  await page.evaluate(() => {
    console.error("e2e-konsole");
    setTimeout(() => {
      throw new Error("e2e-ausnahme");
    }, 0);
  });
  await expect.poll(() => kinds(guard)).toEqual(["console", "pageerror"]);

  // Freigegeben wird gezielt: Die eine Meldung ist erwartet, die andere bleibt ein Fehler.
  guard.allowConsole(/e2e-konsole/);
  expect(guard.unexpected().map((finding) => finding.text)).toEqual(["Error: e2e-ausnahme"]);
});

test("eine Fehlerantwort der API fällt auf, bis der Test genau sie erwartet", async ({ watched }) => {
  const { page, guard } = watched;
  await openPage(page);

  // Ohne Anmeldung antwortet die API mit 401.
  expect(await page.evaluate(async () => (await fetch("/api/v1/account")).status)).toBe(401);
  await expect
    .poll(() => guard.unexpected().map((finding) => new URL(finding.url).pathname))
    .toEqual(["/api/v1/account"]);

  // Ein anderer Status oder ein anderer Pfad gibt die Meldung nicht frei.
  guard.allowStatus(404, "/api/v1/account");
  guard.allowStatus(401, "/api/v1/spaces");
  expect(guard.unexpected()).toHaveLength(1);
  guard.allowStatus(401, "/api/v1/account");
  expect(guard.unexpected()).toEqual([]);
});

test("die Seiten von Keycloak gehören nicht zur Anwendung und bleiben außen vor", async ({ watched }) => {
  const { page, guard } = watched;
  guard.allowSignedOut();
  await page.goto("/");
  await expectSignInPage(page);
  await page.evaluate(() => console.error("e2e-keycloak"));

  // Die Meldungen kommen der Reihe nach an: Steht die der Anwendung da, wäre es die von Keycloak auch.
  await openPage(page);
  await page.evaluate(() => console.error("e2e-anwendung"));
  await expect.poll(() => guard.unexpected().map((finding) => finding.text)).toEqual(["e2e-anwendung"]);
});

test("der Wächter des Tests selbst hängt an jeder Seite, auch an der einer zweiten Person", async ({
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
  // Ohne diese Freigabe scheiterte der Test an genau diesen beiden Meldungen.
  guard.allowConsole(/^e2e-(erste|zweite)-seite$/);
});
