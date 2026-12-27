import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";

// The rules of the Web Content Accessibility Guidelines up to 2.2, levels A and AA (docs/specification.md 3.16).
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** What axe finds wrong inside the element as it is right now, as "rule: element"; empty if it finds nothing. */
export async function accessibilityProblems(page: Page, selector = "main"): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include(selector).withTags(TAGS).analyze();
  return violations.flatMap(({ id, nodes }) => nodes.map(({ target }) => `${id}: ${target.join(" ")}`));
}
