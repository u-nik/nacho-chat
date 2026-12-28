import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

// The rules of the Web Content Accessibility Guidelines up to 2.2, levels A and AA (docs/specification.md 3.16).
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** What axe finds wrong inside the element as it is right now, as "rule: element"; empty if it finds nothing. */
export async function accessibilityProblems(page: Page, selector = "main"): Promise<string[]> {
  return problemsOf(new AxeBuilder({ page }).include(selector).withTags(TAGS));
}

/** No finding of axe inside a layer once it has faded in, by any of its rules, not only those of the guidelines. */
export async function expectAccessible(page: Page, selector: string): Promise<void> {
  // A layer that is still fading in has other contrasts than the one that stands.
  await page.locator(selector).evaluate(async (element) => {
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished));
  });
  expect(await problemsOf(new AxeBuilder({ page }).include(selector))).toEqual([]);
}

async function problemsOf(axe: AxeBuilder): Promise<string[]> {
  const { violations } = await axe.analyze();
  return violations.flatMap(({ id, nodes }) =>
    nodes.filter(({ html }) => !isInitials(id, html)).map(({ target }) => `${id}: ${target.join(" ")}`),
  );
}

/**
 * The initials of a person stand in for a picture and are hidden from screen readers. axe takes them for the label of
 * the button around them, which is named after what it opens ("Show profile of Anna"), like the name next to it.
 */
function isInitials(rule: string, html: string): boolean {
  return rule === "label-content-name-mismatch" && html.includes('data-testid="open-profile-picture"');
}
