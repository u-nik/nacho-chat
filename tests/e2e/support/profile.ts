import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import { call } from "./chat.ts";

// The profile card of a person (docs/specification.md 3.3).

/** What a person says about themselves in one Space. */
export interface OwnCard {
  title?: string | null;
  phone?: string | null;
}

/** The card that is open. */
export function profileCard(page: Page): Locator {
  return page.getByTestId("profile-card");
}

/** The card of this member is open and holds everything the server gives of them. */
export async function expectProfileCard(page: Page, memberId: string): Promise<Locator> {
  const card = profileCard(page);
  await expect(card).toHaveAttribute("data-member-id", memberId);
  await expect(card.getByTestId("profile-card-content")).toHaveAttribute("data-loaded", "true");
  return card;
}

/** Closes the card with Escape. */
export async function closeProfileCard(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(profileCard(page)).toHaveCount(0);
}

/** Writes the title and the phone number of the person of the page in a Space. */
export async function setOwnCard(page: Page, spaceId: string, memberId: string, card: OwnCard): Promise<void> {
  await call(page, "PATCH", `/api/v1/spaces/${spaceId}/members/${memberId}`, card);
}

/** Changes the account of the person of the page, as its form does. */
export async function changeAccount(page: Page, changes: Record<string, unknown>): Promise<void> {
  // The page itself tells the server the time zone of the browser right after the sign-in; before that, the version
  // read here would be an old one.
  await expect
    .poll(async () => (await call<{ timeZone: string | null }>(page, "GET", "/api/v1/account")).timeZone)
    .not.toBeNull();
  const { etag } = await call<{ etag: string }>(page, "GET", "/api/v1/account");
  await call(page, "PATCH", "/api/v1/account", changes, etag);
}

/** No finding of axe within the element: names, roles, contrasts. */
export async function expectAccessible(page: Page, selector: string): Promise<void> {
  // A layer that is still fading in has other contrasts than the one that stands.
  await page.locator(selector).evaluate(async (element) => {
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished));
  });
  const { violations } = await new AxeBuilder({ page }).include(selector).analyze();
  expect(violations.map(({ id, nodes }) => ({ id, at: nodes.map((node) => node.html) }))).toEqual([]);
}
