import { expect, type Locator, type Page } from "@playwright/test";
import { openView } from "./app.ts";

/** Sets the keywords of the person of the page in the space they are in, one per line; the page is then in that view. */
export async function saveKeywords(page: Page, keywords: string[]): Promise<void> {
  await openView(page, "notifications");
  const form = page.getByTestId("keyword-form");
  const before = await form.getAttribute("data-etag");
  await page.getByTestId("keywords-input").fill(keywords.join("\n"));
  await page.getByTestId("keywords-submit").click();
  await expect(form).not.toHaveAttribute("data-etag", before ?? "");
  await expect(form).not.toHaveAttribute("data-unsaved");
}

/** The highlighted keywords in a message or a view. */
export function keywordMatches(scope: Page | Locator): Locator {
  return scope.getByTestId("keyword-match");
}
