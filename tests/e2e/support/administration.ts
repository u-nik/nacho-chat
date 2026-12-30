import { expect, type Locator, type Page } from "@playwright/test";
import { answerName, expectShell, type SpaceSeed } from "./app.ts";
import type { PageGuard } from "./guard.ts";
import { type Person, register, signIn } from "./sign-in.ts";

/**
 * Signs in one of the platform admins of the installation the tests run against (dev/values.local.yaml,
 * `platformAdmins`). Their addresses are fixed, so the accounts outlive a run: the first one registers them, a later one
 * finds them. Each test takes a number of its own.
 */
export async function signInAsPlatformAdmin(page: Page, guard: PageGuard, number: 1 | 2): Promise<Person> {
  const admin: Person = {
    email: `platform-admin-${number}@example.com`,
    password: `nacho-e2e-platform-admin-${number}`,
    name: `E2E Platform Admin ${number}`,
  };
  // The start without a session, and the answer for an account that does not exist yet.
  guard.allowStatus(401, "/api/v1/bootstrap");
  guard.allowStatus(401, "/auth/sign-ins");
  await page.goto("/");
  await signIn(page, admin);
  const shell = page.getByTestId("app-shell");
  const nameGate = page.getByTestId("name-gate");
  const refused = page.getByTestId("sign-in-error");
  await expect(shell.or(nameGate).or(refused).first()).toBeVisible();
  if (await refused.isVisible()) {
    await register(page, admin);
    await expect(nameGate).toBeVisible();
  }
  // Also where an earlier run ended before the account had a name.
  if (await nameGate.isVisible()) {
    await answerName(page, admin);
  }
  await expectShell(page, admin);
  return admin;
}

/** Opens the administration through the account menu. */
export async function openAdministration(page: Page): Promise<void> {
  await page.getByTestId("account-menu").click();
  await page.getByTestId("account-administration").click();
  await expect(page.getByTestId("administration")).toBeVisible();
}

/** The row of a space in the list of the administration. */
export function platformSpaceRow(page: Page, space: SpaceSeed): Locator {
  return page.locator(`[data-testid="platform-space-row"][data-slug="${space.slug}"]`);
}

/** Searches the list of the administration for the space; afterwards it is the only one there. */
export async function findPlatformSpace(page: Page, space: SpaceSeed): Promise<Locator> {
  await page.getByTestId("platform-space-search").fill(space.slug);
  await expect(page.getByTestId("platform-spaces")).toHaveAttribute("data-query", space.slug);
  await expect(page.getByTestId("platform-spaces")).toHaveAttribute("data-stale", "false");
  await expect(page.getByTestId("platform-space-row")).toHaveCount(1);
  return platformSpaceRow(page, space);
}
