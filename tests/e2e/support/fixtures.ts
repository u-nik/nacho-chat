import { type BrowserContext, test as base, expect, type Page } from "@playwright/test";
import { PageGuard } from "./guard.ts";

interface Fixtures {
  /** Ein weiterer Browser mit eigener Session: eine zweite Person neben der aus `page`. */
  newSession: () => Promise<Page>;
  /**
   * Der Wächter jedes Tests: Meldet die Anwendung eine CSP-Verletzung, einen Fehler in der Konsole oder eine
   * unbehandelte Ausnahme, scheitert der Test. Was er erwartet, gibt der Test hier vorher frei.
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
        expect(guard.unexpected(), "Die Anwendung hat Fehler gemeldet, die der Test nicht erwartet").toEqual([]);
      }
    },
    { auto: true },
  ],
  // Ein von Hand geöffneter Kontext erbt die Einstellungen aus playwright.config.ts nicht; die Fixture reicht sie durch.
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
