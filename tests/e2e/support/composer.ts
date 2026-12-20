import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * The field the accounts of a test write in (docs/specification.md 3.7): the rich-text field, which every account has
 * unless it chose otherwise, or the text field with Markdown. The project decides (`metadata.composer` in
 * playwright.config.ts); a test that is about one of them chooses it itself (`chooseComposer`).
 */
export type ComposerMode = "rich" | "markdown";

const chosen = new WeakMap<Page, ComposerMode>();

/** The field of the project. */
export function projectComposer(): ComposerMode {
  return test.info().project.metadata?.composer === "markdown" ? "markdown" : "rich";
}

function modeOf(field: Locator): ComposerMode {
  return chosen.get(field.page()) ?? projectComposer();
}

const APP_ORIGIN = new URL(process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443").origin;
const SETTING_PATH = "/api/v1/account/client-settings/composer";

/**
 * Stores the account's choice through the API, as the switch in the composer does. Pages that are open take it at
 * their next start.
 */
export async function chooseComposer(page: Page, mode: ComposerMode): Promise<void> {
  const headers = { Origin: APP_ORIGIN, "X-Nacho-Csrf": "1" };
  const current = await page.request.fetch(SETTING_PATH, { headers });
  expect(current.ok(), `GET ${SETTING_PATH} responds with ${current.status()}`).toBe(true);
  const { etag } = (await current.json()) as { etag?: string };
  const response = await page.request.fetch(SETTING_PATH, {
    method: "PUT",
    headers: { ...headers, ...(etag === undefined ? {} : { "If-Match": etag }) },
    data: { value: mode },
  });
  expect(response.ok(), `PUT ${SETTING_PATH} responds with ${response.status()}`).toBe(true);
  chosen.set(page, mode);
}

/**
 * For a test about what Markdown typed as text becomes: the account writes in the text field with Markdown, also in a
 * project of the rich-text field. The page starts anew with it.
 */
export async function writeMarkdown(page: Page): Promise<void> {
  await chooseComposer(page, "markdown");
  await page.reload();
  await expect(page.getByTestId("app-shell")).toBeVisible();
}

/** The field shows as the account chose: the rich-text field or the text field with Markdown. */
export async function expectFieldMode(field: Locator): Promise<void> {
  await expect(field).toHaveAttribute("data-field", modeOf(field) === "rich" ? "rich" : "text");
}

/** What the composer or the edit field holds now, in either field (the rich-text field as a reader sees it). */
export function fieldText(field: Locator): Promise<string> {
  return field.evaluate((element) =>
    element instanceof HTMLTextAreaElement ? element.value : (element as HTMLElement).innerText,
  );
}

/**
 * Assertions on what the composer or the edit field holds, in either field: the text field holds the text as typed,
 * the rich-text field shows it (spaces and line breaks as a reader sees them).
 */
export function expectField(field: Locator) {
  const check = async (text: string | RegExp, negated: boolean) => {
    if (modeOf(field) === "markdown") {
      await (negated ? expect(field).not.toHaveValue(text) : expect(field).toHaveValue(text));
      return;
    }
    await expectFieldMode(field);
    const options = { useInnerText: true };
    await (negated ? expect(field).not.toHaveText(text, options) : expect(field).toHaveText(text, options));
  };
  return {
    toHaveValue: (text: string | RegExp) => check(text, false),
    not: { toHaveValue: (text: string | RegExp) => check(text, true) },
    // The rich-text field is no text area: it names its placeholder for assistive technology.
    toHavePlaceholder: async (text: string) => {
      await expectFieldMode(field);
      await expect(field).toHaveAttribute(modeOf(field) === "rich" ? "aria-placeholder" : "placeholder", text);
    },
  };
}
