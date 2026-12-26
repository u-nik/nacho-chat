import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures.ts";

/** One's own status in the header of the sidebar: the button of the menu that changes it. */
export function ownStatus(page: Page): Locator {
  return page.getByTestId("own-status");
}

/** Shows the person as away, or as active again, through the menu of their status. */
export async function toggleAway(page: Page): Promise<void> {
  await ownStatus(page).click();
  await page.getByTestId("own-status-away").click();
  await expect(page.getByTestId("own-status-menu")).toHaveCount(0);
}

/** Opens the form for one's own status. */
export async function openStatusForm(page: Page): Promise<Locator> {
  await ownStatus(page).click();
  await page.getByTestId("own-status-set").click();
  const form = page.getByTestId("custom-status-form");
  await expect(form).toBeVisible();
  return form;
}

/** Saves the form and waits until the header shows the status. */
export async function saveStatus(page: Page, form: Locator, text: string): Promise<void> {
  await form.getByTestId("custom-status-submit").click();
  await expect(form).toHaveCount(0);
  await expect(ownStatus(page)).toHaveAttribute("data-text", text);
}

/** The offer with this text among those used last and the suggestions. */
export function statusOffer(form: Locator, text: string): Locator {
  return form.locator(`[data-testid="custom-status-offer"][data-text="${text}"]`);
}

/** The status next to a name, in whatever shows the member. */
export function statusIn(scope: Locator): Locator {
  return scope.getByTestId("custom-status");
}
