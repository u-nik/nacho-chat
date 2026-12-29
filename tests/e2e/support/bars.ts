import { expect, type Locator, type Page } from "@playwright/test";

/** The bars above the content, from top to bottom (docs/specification.md 3.14, 3.16, 3.29). */
export type BarId = "connection-banner" | "notification-prompt" | "call-dock";

/** What makes a surface a panel of the shell. */
function look(surface: Locator): Promise<Record<string, string>> {
  return surface.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      background: style.backgroundColor,
      border: `${style.borderTopWidth} ${style.borderBottomWidth} ${style.borderTopColor} ${style.borderBottomColor}`,
      corners: `${style.borderTopLeftRadius} ${style.borderBottomRightRadius}`,
      shadow: style.boxShadow,
      text: style.color,
    };
  });
}

async function boxOf(element: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await element.boundingBox();
  if (box === null) {
    throw new Error("the element takes up no space");
  }
  return box;
}

/**
 * In the wide layout, the bars float like the panel below them: the same look, from the rail to 8 px before the edge of
 * the window, one below the other with 8 px between them.
 */
export async function expectFloatingBars(page: Page, bars: BarId[], panel: Locator): Promise<void> {
  for (const bar of bars) {
    await expect(page.getByTestId(bar)).toBeVisible();
  }
  const rail = await boxOf(page.getByTestId("space-rail"));
  const window = await boxOf(page.getByTestId("app-shell"));
  await expect(panel).toHaveCSS("border-top-left-radius", "14px");
  await expect(panel).not.toHaveCSS("box-shadow", "none");
  const expected = await look(panel);
  let top = window.y + 8;
  for (const bar of bars) {
    const box = await boxOf(page.getByTestId(bar));
    expect.soft(await look(page.getByTestId(bar)), bar).toEqual(expected);
    expect.soft({ x: box.x, right: box.x + box.width, y: box.y }, bar).toEqual({
      x: rail.x + rail.width,
      right: window.x + window.width - 8,
      y: top,
    });
    top = box.y + box.height + 8;
  }
  expect((await boxOf(panel)).y).toBe(top);
}

/**
 * In the narrow layout, the bars are strips of the full width without a gap. At 320 px, nothing scrolls sideways, and
 * what a bar says and offers lies inside it.
 */
export async function expectStrips(page: Page, bars: BarId[]): Promise<void> {
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(page.getByTestId("app-shell")).toHaveAttribute("data-layout", "narrow");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  let top = 0;
  for (const id of bars) {
    const bar = page.getByTestId(id);
    await expect(bar).toHaveCSS("border-top-left-radius", "0px");
    await expect(bar).toHaveCSS("box-shadow", "none");
    const box = await boxOf(bar);
    expect.soft({ x: box.x, width: box.width, y: box.y }, id).toEqual({ x: 0, width: 320, y: top });
    top = box.y + box.height;
    // The text keeps a width in which it can be read, and every button is there in full.
    expect.soft((await boxOf(bar.locator("p, a").first())).width, id).toBeGreaterThanOrEqual(120);
    for (const button of await bar.getByRole("button").all()) {
      const place = await boxOf(button);
      expect.soft(place.x, id).toBeGreaterThanOrEqual(0);
      expect.soft(place.x + place.width, id).toBeLessThanOrEqual(320);
      expect.soft(place.y + place.height, id).toBeLessThanOrEqual(top);
      await button.click({ trial: true });
    }
  }
}
