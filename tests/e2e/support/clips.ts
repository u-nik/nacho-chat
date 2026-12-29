import { expect, type Locator, type Page } from "@playwright/test";

export type ClipKind = "audio" | "video";

/** The panel of the clip that is recorded or waits at this composer; for the page as a whole, at its only one. */
export function clipPanel(composer: Page | Locator): Locator {
  return composer.getByTestId("clip-panel");
}

/** Records a clip at this composer, of a good second or longer; it then waits there to be listened to. */
export async function recordClip(composer: Page | Locator, kind: ClipKind, until = "0:01"): Promise<Locator> {
  await composer.getByTestId(`composer-record-${kind}`).click();
  const panel = clipPanel(composer);
  await expect(panel).toHaveAttribute("data-phase", "recording");
  await expect(panel.getByTestId("clip-elapsed")).toHaveText(until, { timeout: 20_000 });
  await panel.getByTestId("clip-stop").click();
  await expect(panel).toHaveAttribute("data-phase", "review");
  return panel;
}

/** Records a clip and hands it over to the files of the composer. Returns its name. */
export async function attachClip(composer: Page | Locator, kind: ClipKind, until?: string): Promise<string> {
  const panel = await recordClip(composer, kind, until);
  const name = (await player(panel).getByTestId("attachment-name").textContent()) ?? "";
  await panel.getByTestId("clip-attach").click();
  await expect(panel).toHaveCount(0);
  return name;
}

/** The player of audio or video in a message or in the panel of a clip. */
export function player(scope: Locator): Locator {
  return scope.getByTestId("media-player");
}

/** Where the audio or video element stands, in seconds. */
export function positionOf(scope: Locator): Promise<number> {
  return scope.getByTestId("media-element").evaluate((element: HTMLMediaElement) => element.currentTime);
}

/** The clip has begun to play: sound or picture arrives. */
export async function expectPlays(scope: Locator): Promise<void> {
  await expect(scope).toHaveAttribute("data-playing", "true");
  await expect.poll(() => positionOf(scope)).toBeGreaterThan(0);
}

/** From its next load on, the page keeps the addresses of what it has let go of. Goes with `expectDiscarded`. */
export async function watchDiscards(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const discarded: string[] = [];
    Object.assign(window, { nachoE2eDiscarded: discarded });
    const original = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (address) => {
      discarded.push(address);
      original(address);
    };
  });
}

/** The address from which the clip that waits in this panel plays, in this tab alone. */
export async function addressOf(panel: Locator): Promise<string> {
  const element = panel.getByTestId("media-element");
  await expect(element).toHaveAttribute("src", /^blob:/);
  return (await element.getAttribute("src")) ?? "";
}

/**
 * The page has discarded the clip that played from this address. Without a composer nothing on the page tells: a clip
 * that is gone and one that waits for its composer to come back look the same.
 */
export async function expectDiscarded(page: Page, address: string): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        (sought) => (window as unknown as { nachoE2eDiscarded: string[] }).nachoE2eDiscarded.includes(sought),
        address,
      ),
    )
    .toBe(true);
}
