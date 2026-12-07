import { type BrowserContext, test as base, expect, type Page } from "@playwright/test";
import { PageGuard } from "./guard.ts";

interface Fixtures {
  /** Another browser with its own session: a second person next to the one from `page`. */
  newSession: () => Promise<Page>;
  /**
   * The guard of every test: if the application reports a CSP violation, an error in the console or an unhandled
   * exception, the test fails. The test allows here beforehand what it expects.
   */
  guard: PageGuard;
}

export const test = base.extend<Fixtures>({
  guard: [
    async ({ context }, use, testInfo) => {
      const guard = new PageGuard();
      await guard.watch(context);
      await use(guard);
      if (testInfo.status !== "skipped") {
        expect(guard.unexpected(), "The application reported errors that the test does not expect").toEqual([]);
      }
    },
    { auto: true },
  ],
  // A context opened by hand does not inherit the settings from playwright.config.ts; the fixture passes them on.
  newSession: async ({ browser, baseURL, locale, guard }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext({
        ...(baseURL === undefined ? {} : { baseURL }),
        ...(locale === undefined ? {} : { locale }),
      });
      contexts.push(context);
      await guard.watch(context);
      return context.newPage();
    });
    for (const context of contexts) {
      await context.close();
    }
  },
});

export { expect } from "@playwright/test";
