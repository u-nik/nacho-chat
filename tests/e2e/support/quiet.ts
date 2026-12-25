import { expect, type Page } from "@playwright/test";

/** Opens the account menu and waits for what it says about the notifications. */
export async function expectNotice(page: Page, kind: "paused" | "outside" | "anyway" | null): Promise<void> {
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("quiet-pause")).toBeVisible();
  const notice = page.getByTestId("quiet-notice");
  if (kind === null) {
    await expect(notice).toHaveCount(0);
  } else {
    await expect(notice).toHaveAttribute("data-kind", kind);
  }
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("quiet-pause")).toHaveCount(0);
}

/** Pauses the notifications through the account menu. */
export async function pauseFor(page: Page, choice: string): Promise<void> {
  await page.getByTestId("account-menu").click();
  await page.getByTestId("quiet-pause").click();
  await page.locator(`[data-testid="quiet-choice"][data-choice="${choice}"]`).click();
  await expect(page.getByTestId("quiet-choices")).toHaveCount(0);
}

/** Ends the pause through the account menu. */
export async function resume(page: Page): Promise<void> {
  await page.getByTestId("account-menu").click();
  await page.getByTestId("quiet-resume").click();
  await expect(page.getByTestId("quiet-resume")).toHaveCount(0);
}
