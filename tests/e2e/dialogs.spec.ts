import type { Locator, Page } from "@playwright/test";
import { apiError, chooseInSubmenu, createSpace, openView, signUp } from "./support/app.ts";
import {
  call,
  createChannel,
  expectConversation,
  mainChannel,
  openChannelMenu,
  openDirect,
  ownMemberId,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";
import { unique } from "./support/unique.ts";

// The build of a dialog (docs/specification.md 3.16): its widths, and that only its content scrolls. With scrollbars that
// are always shown, as Windows draws them; Playwright hides them otherwise.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function rectOf(element: Locator): Promise<Rect> {
  return element.evaluate((node) => {
    const { left, top, right, bottom } = node.getBoundingClientRect();
    return { left, top, right, bottom };
  });
}

/** The areas in the dialog that scroll, each with the width of its scrollbar. */
function scrollers(dialog: Locator): Promise<(Rect & { slot: string; scrollbar: number })[]> {
  return dialog.evaluate((box) =>
    [box, ...box.querySelectorAll("*")].flatMap((node) => {
      const scrolls = ["auto", "scroll"].includes(getComputedStyle(node).overflowY);
      if (!(node instanceof HTMLElement) || !scrolls || node.scrollHeight <= node.clientHeight) {
        return [];
      }
      const { left, top, right, bottom } = node.getBoundingClientRect();
      return [
        { left, top, right, bottom, slot: node.dataset.slot ?? "", scrollbar: node.offsetWidth - node.clientWidth },
      ];
    }),
  );
}

/** Opened when it has stopped growing: what it measures during the animation is not its size. */
async function opened(dialog: Locator): Promise<Locator> {
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate((node) => node.getAnimations().length)).toBe(0);
  return dialog;
}

/** An on-screen keyboard as Safari on iOS shows it: only the visual viewport becomes smaller, not the window. */
async function showKeyboard(page: Page, visible: { height: number; offsetTop: number }): Promise<void> {
  await page.evaluate(({ height, offsetTop }) => {
    const viewport = window.visualViewport;
    if (viewport !== null) {
      Object.defineProperty(viewport, "height", { configurable: true, get: () => height });
      Object.defineProperty(viewport, "offsetTop", { configurable: true, get: () => offsetTop });
      viewport.dispatchEvent(new Event("resize"));
    }
  }, visible);
}

async function openCommandDialog(page: Page): Promise<Locator> {
  await page.getByTestId("command-create").click();
  return opened(page.getByTestId("create-command-dialog"));
}

test("in a dialog only the content scrolls: title, close button and Save stay in view, and the scrollbar is clear of the border", async ({
  page,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "integrations");
  await page.setViewportSize({ width: 1000, height: 600 });
  const dialog = await openCommandDialog(page);
  const title = dialog.getByRole("heading").first();
  const close = dialog.locator('[data-slot="dialog-close"][aria-label]');
  const save = dialog.getByTestId("command-form-submit");
  const last = dialog.getByTestId("command-bot-name-input");

  const box = await rectOf(dialog);
  expect(box.right - box.left).toBe(576);
  const areas = await scrollers(dialog);
  expect(areas.map((area) => area.slot)).toEqual(["dialog-body"]);
  for (const area of areas) {
    expect(area.scrollbar).toBeGreaterThan(0);
    expect(box.right - area.right).toBeGreaterThanOrEqual(8);
    expect(box.bottom - area.bottom).toBeGreaterThanOrEqual(8);
    expect(area.top - box.top).toBeGreaterThanOrEqual(8);
  }
  // The box itself has nothing to scroll, which a focus or a jump to a field would otherwise do.
  expect(await dialog.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
  await expect(last).not.toBeInViewport();
  for (const fixed of [title, close, save]) {
    await expect(fixed).toBeInViewport({ ratio: 1 });
  }
  await last.fill("Rechnungen");
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByTestId("command-name-input")).not.toBeInViewport();
  for (const fixed of [title, close, save]) {
    await expect(fixed).toBeInViewport({ ratio: 1 });
  }

  // "Save" is within reach wherever the content stands: the field it refuses comes into view, clear of the buttons.
  await save.click();
  const error = dialog.getByTestId("command-name-input-error");
  await expect(error).toBeInViewport({ ratio: 1 });
  expect((await rectOf(error)).bottom).toBeLessThanOrEqual((await rectOf(save)).top);

  // Refused once more, the field comes back into view, although its error has been there all along.
  await last.fill("Rechnungen 2");
  await expect(error).not.toBeInViewport();
  await save.click();
  await expect(error).toBeInViewport({ ratio: 1 });
});

test("the choice that a token lacks comes into view when it is refused", async ({ page }) => {
  await signUp(page, newPerson());
  const main = await mainChannel(page, await createSpace(page));
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/bots`, { name: "Helfer" });
  await openView(page, "integrations");
  await page.setViewportSize({ width: 1000, height: 600 });
  await page.getByTestId("bot-card").first().getByTestId("token-create").click();
  const dialog = page.getByTestId("token-dialog");
  await dialog.getByTestId("token-name-input").fill("Skript");
  await dialog.locator('[role="checkbox"][aria-checked="true"]').click();
  await dialog.getByTestId("token-name-input").focus();
  const error = dialog.getByTestId("token-scopes-error");
  await dialog.getByTestId("token-form-submit").click();
  await expect(error).toBeInViewport({ ratio: 1 });
});

test("what the server refuses comes into view, also when something else has failed while the form was saved", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  const held = () => {
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { release, released };
  };
  // The view's list of bots fails, so that the dialog asks for it again.
  let bots = Promise.resolve();
  guard.allowStatus(403, /\/bots$/);
  await page.route(/\/api\/v1\/spaces\/[^/]+\/bots(\?|$)/, async (route) => {
    await bots;
    await route.fulfill(apiError(403, "forbidden"));
  });
  const answer = held();
  guard.allowStatus(422, /\/custom-commands$/);
  await page.route(/\/api\/v1\/spaces\/[^/]+\/custom-commands$/, async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    await answer.released;
    await route.fulfill(apiError(422, "validation_failed", [{ field: "name", code: "reserved" }]));
  });
  await openView(page, "integrations");
  await expect(page.getByTestId("error-panel")).toBeVisible();
  await page.setViewportSize({ width: 1000, height: 560 });
  const list = held();
  bots = list.released;
  const dialog = await openCommandDialog(page);
  await dialog.getByTestId("command-name-input").fill("stand");
  await dialog.getByTestId("command-url-input").fill("https://example.com/stand");
  await dialog.getByTestId("command-bot-name-input").fill("Standbot");
  await dialog.getByTestId("command-form-submit").click();
  await expect(dialog.getByTestId("command-form-submit")).toHaveAttribute("aria-busy", "true");
  const scrolled = () => dialog.locator('[data-slot="dialog-body"]').evaluate((body) => body.scrollTop);
  const before = await scrolled();
  expect(before).toBeGreaterThan(0);

  list.release();
  await expect(dialog.getByTestId("command-bots-error")).toBeAttached();
  expect(await scrolled()).toBeGreaterThanOrEqual(before);
  const refused = dialog.getByTestId("command-name-input-error");
  answer.release();
  await expect(refused).toBeInViewport({ ratio: 1 });
});

test("on a phone a dialog fills the window, and in a low window its title and its buttons scroll along", async ({
  page,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "integrations");
  await page.setViewportSize({ width: 320, height: 568 });
  const dialog = await openCommandDialog(page);
  const save = dialog.getByTestId("command-form-submit");
  expect(await rectOf(dialog)).toEqual({ left: 0, top: 0, right: 320, bottom: 568 });
  expect((await scrollers(dialog)).map((area) => area.slot)).toEqual(["dialog-body"]);
  await expect(save).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.setViewportSize({ width: 844, height: 390 });
  expect((await scrollers(dialog)).map((area) => area.slot)).toEqual(["dialog-frame"]);
  await expect(save).not.toBeInViewport();
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("heading").first()).not.toBeInViewport();

  // The on-screen keyboard makes the window low while somebody writes: the field stays in view, also when it closes.
  await page.setViewportSize({ width: 390, height: 740 });
  const last = dialog.getByTestId("command-bot-name-input");
  await last.fill("Rechnungen");
  for (const height of [400, 740]) {
    await page.setViewportSize({ width: 390, height });
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(last).toBeFocused();
  }
});

test("above an on-screen keyboard that leaves the window as it is, a dialog is as in a low window", async ({
  page,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "integrations");
  await page.setViewportSize({ width: 390, height: 664 });
  const dialog = await openCommandDialog(page);
  const last = dialog.getByTestId("command-bot-name-input");
  await last.fill("Rechnungen");
  expect((await scrollers(dialog)).map((area) => area.slot)).toEqual(["dialog-body"]);

  await showKeyboard(page, { height: 350, offsetTop: 0 });
  await expect.poll(() => rectOf(dialog)).toEqual({ left: 0, top: 0, right: 390, bottom: 350 });
  expect((await scrollers(dialog)).map((area) => area.slot)).toEqual(["dialog-frame"]);
  await expect.poll(async () => (await rectOf(last)).bottom).toBeLessThanOrEqual(350);
  await expect(last).toBeFocused();
});

test("a dialog with one short field and a confirmation prompt are narrower, and a prompt stays a card on a phone", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await expectConversation(page, (await mainChannel(page, space)).name);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-group").click();
  await chooseInSubmenu(page, page.getByTestId("conversation-menu-new-group"));
  const group = await opened(page.getByTestId("channel-group-dialog"));
  const narrow = await rectOf(group);
  expect(narrow.right - narrow.left).toBe(448);
  await page.getByTestId("channel-group-name-input").fill("Projekte");

  // Closing with unsaved input asks first.
  await page.keyboard.press("Escape");
  const prompt = await opened(page.getByTestId("alert-dialog"));
  const card = await rectOf(prompt);
  expect(card.right - card.left).toBe(448);
  await page.setViewportSize({ width: 320, height: 568 });
  const small = await rectOf(prompt);
  expect(small.left).toBe(24);
  expect(small.right).toBe(320 - 24);
  await expect(page.getByTestId("alert-confirm")).toBeInViewport({ ratio: 1 });
});

test("the list of the quick switcher keeps its scrollbar clear of the border and the corners", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await expectConversation(page, (await mainChannel(page, space)).name);
  // Low enough that a short list does not fit either.
  await page.setViewportSize({ width: 1000, height: 480 });
  await page.keyboard.press("ControlOrMeta+k");
  const switcher = await opened(page.getByTestId("quick-switcher"));
  const box = await rectOf(switcher);
  expect(box.right - box.left).toBe(512);
  const list = await rectOf(page.getByTestId("switcher-list"));
  expect(box.right - list.right).toBeGreaterThanOrEqual(8);
  expect(box.bottom - list.bottom).toBeGreaterThanOrEqual(8);

  // On a phone it fills the window, also above the on-screen keyboard.
  await page.setViewportSize({ width: 360, height: 400 });
  await expect.poll(() => rectOf(switcher)).toEqual({ left: 0, top: 0, right: 360, bottom: 400 });

  // On a tablet it stands in the part that the keyboard leaves, also where the browser has scrolled that part.
  await page.setViewportSize({ width: 1000, height: 740 });
  await expect.poll(async () => (await rectOf(switcher)).top).toBe(96);
  await showKeyboard(page, { height: 200, offsetTop: 80 });
  const heights = async () => {
    const { top, bottom } = await rectOf(switcher);
    return { top, bottom };
  };
  await expect.poll(heights).toEqual({ top: 80 + 24, bottom: 80 + 200 - 24 });
  await expect(page.getByTestId("switcher-input")).toBeInViewport({ ratio: 1 });
});

test("in the header of every conversation, 4 px separate the icon from the name", async ({ page, newSession }) => {
  const { space, main, bensPage } = await spaceWithTwo(page, newSession);
  const header = page.getByTestId("conversation-header");
  const distance = async () => {
    const icon = await rectOf(header.locator("h1 svg").first());
    const name = await rectOf(header.getByTestId("conversation-name"));
    return Math.round((name.left - icon.right) * 10) / 10;
  };
  const channel = await createChannel(page, space, `intern-${unique()}`, { private: true });
  const [own, bens] = [await ownMemberId(page, space), await ownMemberId(bensPage, space)];
  const conversations = [
    ["public", main],
    ["private", channel],
    ["dm", await openDirect(page, space, [bens])],
    ["dm", await openDirect(page, space, [own])],
  ] as const;
  for (const [kind, conversation] of conversations) {
    await page.goto(`/s/${space.slug}/c/${conversation.id}`);
    await expect(header).toHaveAttribute("data-kind", kind);
    expect(await distance()).toBe(4);
  }
});
