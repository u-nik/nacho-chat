import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, test as base, expect, type Locator, type Page } from "@playwright/test";
import { CLIENT_NAME } from "./application.ts";
import { CONTENT, type Content, type Language, type PersonKey } from "./content.ts";
import { type Demo, readDemo, sessionFile } from "./state.ts";

const PICTURES = fileURLToPath(new URL("../../../apps/docs/src/assets/screenshots/", import.meta.url));
// The text column of the documentation is about this wide: a picture of a small part keeps the size of its text.
const MIN_WIDTH = 760;
const PADDING = 24;
const QUALITY = 0.86;

export interface Stage {
  /** A page of Anna, who owns the Space; `as` opens one of somebody else. */
  page: Page;
  as: (person: PersonKey | null, viewport?: { width: number; height: number }) => Promise<Page>;
  demo: Demo;
  content: Content;
  language: Language;
}

/** What a picture shows: these parts of the page with the space around them; without any, the whole window. */
export type Target = { page?: Page; parts?: Locator[]; minWidth?: number; padding?: number };

/**
 * The page as an installation with every feature shows it: with calls, link previews and outbound integrations, which
 * the development server does not announce, and with the providers for the sign-in people know.
 */
async function announceEverything(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const element = document.getElementById("public-config");
      if (element?.textContent) {
        observer.disconnect();
        element.textContent = JSON.stringify({
          ...(JSON.parse(element.textContent) as object),
          appName: "Nacho",
          calls: true,
          linkPreviews: true,
          outboundIntegrations: true,
          connectedApplications: true,
          providers: [
            { id: "google", name: "Google" },
            { id: "microsoft", name: "Microsoft" },
          ],
        });
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
}

/** Ben, Clara and Deniz are at work while the pictures are taken: their pages stay open. */
const test = base.extend<object, { colleagues: undefined }>({
  colleagues: [
    async ({ browser }, use, workerInfo) => {
      const { language } = workerInfo.project.metadata as { language: Language };
      const { baseURL, locale } = workerInfo.project.use;
      const demo = readDemo(language);
      const contexts = await Promise.all(
        (["ben", "clara", "deniz"] as const).map(async (person) => {
          const context = await browser.newContext({
            baseURL: baseURL as string,
            locale: locale as string,
            storageState: sessionFile(language, person),
          });
          const page = await context.newPage();
          await page.goto(`/s/${demo.space.slug}/channels`);
          await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open", {
            timeout: 20_000,
          });
          return context;
        }),
      );
      await use(undefined);
      await Promise.all(contexts.map((context) => context.close()));
    },
    { scope: "worker", auto: true },
  ],
});

async function clipOf(page: Page, parts: Locator[], minWidth: number, padding: number) {
  const boxes = await Promise.all(parts.map((part) => part.boundingBox()));
  const found = boxes.filter((box) => box !== null);
  expect(found.length, "the parts of the picture are visible").toBe(parts.length);
  const window = page.viewportSize() ?? { width: 1200, height: 760 };
  let left = Math.min(...found.map((box) => box.x)) - padding;
  let right = Math.max(...found.map((box) => box.x + box.width)) + padding;
  const missing = Math.min(minWidth, window.width) - (right - left);
  if (missing > 0) {
    left -= missing / 2;
    right += missing / 2;
  }
  // A picture wider than its part moves back into the window instead of getting narrower.
  const shift = left < 0 ? -left : Math.min(0, window.width - right);
  left = Math.max(0, left + shift);
  right = Math.min(window.width, right + shift);
  const top = Math.max(0, Math.min(...found.map((box) => box.y)) - padding);
  const bottom = Math.min(window.height, Math.max(...found.map((box) => box.y + box.height)) + padding);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** How the name of a channel begins that a picture opens for itself. */
export const OWN_CHANNEL = "picture-";

/** What a picture opened for itself stays in the Space, and shows in the sidebar of no other one. */
async function hideOwnChannels(page: Page): Promise<void> {
  await page.evaluate((prefix) => {
    for (const link of document.querySelectorAll(`[data-testid="conversation-link"][data-name^="${prefix}"]`)) {
      (link.closest("li") ?? link).remove();
    }
  }, OWN_CHANNEL);
}

/**
 * Addresses and slugs are unique to every run of the setup; the pictures show them without what makes them so, at the
 * address the documentation uses, and call the application of the tests by a name that fits the language.
 */
async function hideRun(page: Page, slug: string, assistant: string): Promise<void> {
  const [, language = "", run = ""] = /-([a-z]{2})-([^-]+)$/.exec(slug) ?? [];
  await page.evaluate(
    ([domain, ending, client, name]) => {
      const clean = (text: string) =>
        text
          .replaceAll(domain, "aurora.example")
          .replaceAll(ending, "")
          .replaceAll(client, name)
          .replace(/https:\/\/app\.nacho\.localhost(:\d+)?/g, "https://chat.example.com");
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = node.nodeValue ?? "";
        if (clean(text) !== text) {
          node.nodeValue = clean(text);
        }
      }
      for (const input of document.querySelectorAll("input")) {
        if (clean(input.value) !== input.value) {
          input.value = clean(input.value);
        }
      }
    },
    [`${language}-${run}.example`, `-${language}-${run}`, CLIENT_NAME, assistant] as const,
  );
}

/**
 * Chromium writes a field for a date or a time in the language of the computer; the German pictures show it as readers
 * see it.
 */
async function germanDates(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const input of document.querySelectorAll<HTMLInputElement>('input[type="date"]')) {
      const [year, month, day] = input.value.split("-");
      input.type = "text";
      input.value = day ? `${day}.${month}.${year}` : "";
      input.placeholder = "TT.MM.JJJJ";
    }
    // Its value is HH:MM, as German clocks show it.
    for (const input of document.querySelectorAll<HTMLInputElement>('input[type="time"]')) {
      input.type = "text";
    }
  });
}

/** The browser encodes the picture as WebP, so that no image library is needed. */
async function encode(context: BrowserContext, png: Buffer): Promise<Buffer> {
  const page = await context.newPage();
  const webp = await page.evaluate(
    async ([source, quality]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d")?.drawImage(image, 0, 0);
      return canvas.toDataURL("image/webp", quality).split(",")[1] ?? "";
    },
    [png.toString("base64"), QUALITY] as const,
  );
  await page.close();
  return Buffer.from(webp, "base64");
}

/** Takes one picture of the documentation in the language of the project. */
export function picture(name: string, prepare: (stage: Stage) => Promise<Target | undefined>): void {
  test(name, async ({ browser, baseURL, locale, timezoneId, viewport, deviceScaleFactor, colorScheme }, testInfo) => {
    const language = testInfo.project.metadata.language as Language;
    const contexts: BrowserContext[] = [];
    const as: Stage["as"] = async (person, size) => {
      const context = await browser.newContext({
        baseURL: baseURL as string,
        locale: locale as string,
        timezoneId: timezoneId as string,
        viewport: size ?? viewport,
        deviceScaleFactor: deviceScaleFactor as number,
        colorScheme,
        reducedMotion: "reduce",
        ...(person === null ? {} : { storageState: sessionFile(language, person) }),
      });
      contexts.push(context);
      await announceEverything(context);
      // What a picture types stays in its own window: saved, it would be a draft in every other one.
      await context.route(/\/draft$/, (route) => route.abort());
      return context.newPage();
    };
    const page = await as("anna");
    const stage: Stage = { page, as, demo: readDemo(language), content: CONTENT[language], language };
    const target = (await prepare(stage)) ?? {};
    const shown = target.page ?? page;
    // Pictures and fonts are there, and nothing is on its way in or out.
    await shown.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((image) => image.decode().catch(() => undefined)));
    });
    await shown.waitForTimeout(400);
    await hideOwnChannels(shown);
    await hideRun(shown, stage.demo.space.slug, stage.content.assistant.name);
    if (language === "de") {
      await germanDates(shown);
    }
    const clip =
      target.parts && (await clipOf(shown, target.parts, target.minWidth ?? MIN_WIDTH, target.padding ?? PADDING));
    const png = await shown.screenshot(clip ? { clip } : {});
    const context = await browser.newContext();
    contexts.push(context);
    const file = `${PICTURES}${language}/${name}.webp`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, await encode(context, png));
    for (const open of contexts) {
      await open.close();
    }
  });
}
