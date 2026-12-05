import { type BrowserContext, test as base, type Page } from "@playwright/test";

interface Fixtures {
  /** Ein weiterer Browser mit eigener Session: eine zweite Person neben der aus `page`. */
  newSession: () => Promise<Page>;
}

// Ein von Hand geöffneter Kontext erbt die Einstellungen aus playwright.config.ts nicht; die Fixture reicht sie durch.
export const test = base.extend<Fixtures>({
  newSession: async ({ browser, baseURL, locale }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext({
        ...(baseURL === undefined ? {} : { baseURL }),
        ...(locale === undefined ? {} : { locale }),
      });
      contexts.push(context);
      return context.newPage();
    });
    for (const context of contexts) {
      await context.close();
    }
  },
});

export { expect } from "@playwright/test";
