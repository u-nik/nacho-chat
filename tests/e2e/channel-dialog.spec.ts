import type { Page } from "@playwright/test";
import { apiError, cancelAlert, confirmAlert } from "./support/app.ts";
import {
  type ChannelTab,
  createChannel,
  expectChannelTab,
  expectConversation,
  joinChannel,
  memberOption,
  openChannelInfo,
  openChannelMenu,
  openChannelTab,
  openConversation,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { namesIn } from "./support/sidebar.ts";
import { unique } from "./support/unique.ts";

// The dialog of a channel: its tabs, the one form behind two of them and the quick buttons (docs/specification.md 3.5).

// Playwright hides the scrollbars; a system that always shows them takes their width from the content.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const CONVERSATION_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+$/;

function tabsOf(page: Page): Promise<string[]> {
  return page
    .getByTestId("channel-tabs")
    .getByRole("tab")
    .evaluateAll((tabs) => tabs.map((tab) => tab.dataset.testid?.replace("channel-tab-", "") ?? ""));
}

async function openAt(page: Page, entry: string, tab: ChannelTab): Promise<void> {
  await openChannelMenu(page);
  await page.getByTestId(`conversation-menu-${entry}`).click();
  await expectChannelTab(page, tab);
  // Focus is on the tab, from where the arrow keys lead to the others.
  await expect(page.getByTestId(`channel-tab-${tab}`)).toBeFocused();
}

test("each entry of the menu opens the dialog at its tab, and whoever may not manage webhooks gets no such tab", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `reiter-${unique()}`);
  await openConversation(page, channel.name);
  const contents = {
    settings: "channel-setting-private",
    members: "channel-member-list",
    workflows: "channel-workflows",
    webhooks: "channel-webhooks",
  } as const;
  for (const [entry, tab] of [
    ["details", "settings"],
    ["members", "members"],
    ["workflows", "workflows"],
    ["webhooks", "webhooks"],
  ] as const) {
    await openAt(page, entry, tab);
    await expect(page.getByTestId(contents[tab])).toBeVisible();
    expect(await tabsOf(page)).toEqual(["info", "members", "settings", "workflows", "webhooks"]);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("channel-dialog")).toBeHidden();
    await expect(page.getByTestId("conversation-menu")).toBeFocused();
  }

  // Ben is a member: he changes the topic of the channel he is in, and webhooks are not his.
  await openAt(bensPage, "details", "settings");
  expect(await tabsOf(bensPage)).toEqual(["info", "members", "settings", "workflows"]);
  await expect(bensPage.getByTestId("channel-tab-count")).toHaveText("2");
  // With the keyboard alone, past the last tab to the first.
  await bensPage.keyboard.press("ArrowRight");
  await expectChannelTab(bensPage, "workflows");
  await bensPage.keyboard.press("ArrowRight");
  await expectChannelTab(bensPage, "info");
  await expect(bensPage.getByTestId("channel-settings-name")).toHaveValue(main.name);

  // Anna manages his channel without being in it: she sees no workflows, and has no quick buttons there.
  const bens = await createChannel(bensPage, space, `bens-${unique()}`);
  await page.goto(`/s/${space.slug}/c/${bens.id}`);
  await expect(page.getByTestId("join-channel")).toBeVisible();
  await openAt(page, "members", "members");
  expect(await tabsOf(page)).toEqual(["info", "members", "settings", "webhooks"]);
  await expect(page.getByTestId("channel-quick-buttons")).toHaveCount(0);
});

test("input stays when the tab changes, saving one tab keeps the others, and closing asks from every tab", async ({
  page,
  newSession,
}) => {
  const { ben, space } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `eingaben-${unique()}`);
  await openConversation(page, channel.name);
  const dialog = page.getByTestId("channel-dialog");

  await openChannelInfo(page);
  await page.getByTestId("channel-settings-topic").fill("Noch nicht gespeichert");
  await openChannelTab(page, "webhooks");
  await page.getByTestId("webhook-create").click();
  await page.getByTestId("webhook-name-input").fill("Alarme");
  await openChannelTab(page, "members");
  await expect(page.getByTestId("channel-member-list")).toBeVisible();
  // On a tab with nothing of its own to save, closing asks about the others.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await cancelAlert(page);
  await expectChannelTab(page, "members");
  await page.getByTestId("channel-members-add").click();
  await memberOption(page, ben).click();

  // Everything is still there.
  await openChannelTab(page, "settings");
  await openChannelTab(page, "info");
  await expect(page.getByTestId("channel-settings-topic")).toHaveValue("Noch nicht gespeichert");
  await openChannelTab(page, "webhooks");
  await expect(page.getByTestId("webhook-name-input")).toHaveValue("Alarme");
  await openChannelTab(page, "members");
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");

  // Saving the topic closes nothing that is still open elsewhere.
  await openChannelTab(page, "settings");
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("toast-channel-saved")).toBeVisible();
  await expect(page.getByTestId("conversation-topic")).toHaveText("Noch nicht gespeichert");
  await expect(page.getByTestId("channel-settings-save")).toBeDisabled();
  await expectChannelTab(page, "settings");

  // The person is added; the webhook alone is left, and closing asks about it from here.
  await openChannelTab(page, "members");
  await page.getByTestId("add-channel-members-submit").click();
  await expect(page.getByTestId("channel-member-row")).toHaveCount(2);
  await expect(page.getByTestId("channel-tab-count")).toHaveText("2");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await confirmAlert(page);
  await expect(dialog).toBeHidden();
});

test("a refused field leads back to it from another tab, whether the check or the server refuses it", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, main } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `falsch-${unique()}`);
  await openConversation(page, channel.name);
  const name = page.getByTestId("channel-settings-name");
  const error = page.getByTestId("channel-settings-name-error");

  await openChannelInfo(page);
  await name.fill("");
  await openChannelTab(page, "settings");
  await page.getByTestId("channel-settings-save").click();
  await expectChannelTab(page, "info");
  await expect(name).toBeFocused();
  await expect(error).toHaveAttribute("data-code", "required");

  guard.allowStatus(409, CONVERSATION_PATH);
  await name.fill(main.name);
  await openChannelTab(page, "settings");
  await page.getByTestId("channel-settings-save").click();
  await expectChannelTab(page, "info");
  await expect(name).toBeFocused();
  await expect(error).toHaveAttribute("data-code", "taken");
  await expect(error).toBeInViewport();

  // The field leads there once: from then on the tabs are the person's again.
  await openChannelTab(page, "settings");
  await page.getByTestId("channel-setting-default").click();
  await expectChannelTab(page, "settings");
});

// In a low window the buttons and the note above them scroll along with the content.
for (const [where, height] of [
  ["", 720],
  [", in a low window too", 390],
] as const) {
  test(`whoever has gone on to another tab while the form is saved is led back when that fails${where}`, async ({
    page,
    newSession,
    guard,
  }) => {
    const { space } = await spaceWithTwo(page, newSession);
    const channel = await createChannel(page, space, `langsam-${unique()}`);
    await openConversation(page, channel.name);
    await page.setViewportSize({ width: 1280, height });
    await openChannelInfo(page);
    await page.getByTestId("channel-settings-topic").fill("Kommt nicht an");
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    guard.allowStatus(500, CONVERSATION_PATH);
    await page.route(`**/api/v1/spaces/*/conversations/${channel.id}`, async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.fallback();
        return;
      }
      await held;
      await route.fulfill(apiError(500, "internal"));
    });
    await page.getByTestId("channel-settings-save").click();
    await openChannelTab(page, "members");
    await expect(page.getByTestId("channel-member-list")).toBeVisible();
    answer();
    await expectChannelTab(page, "settings");
    await expect(page.getByTestId("channel-tab-settings")).toBeFocused();
    await expect(page.getByTestId("channel-settings-error")).toBeInViewport({ ratio: 1 });
    // Nothing is lost, and nothing leads anywhere any more.
    await openChannelTab(page, "members");
    await openChannelTab(page, "info");
    await expect(page.getByTestId("channel-settings-topic")).toHaveValue("Kommt nicht an");
  });
}

test("the conflict of the form shows on both of its tabs", async ({ page, newSession }) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `konflikt-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await openChannelInfo(page);
  await page.getByTestId("channel-settings-topic").fill("Annas Thema");
  await openChannelInfo(bensPage);
  await bensPage.getByTestId("channel-settings-description").fill("Bens Beschreibung");
  await bensPage.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("conflict-notice")).toBeInViewport({ ratio: 1 });
  await openChannelTab(page, "settings");
  await expect(page.getByTestId("conflict-notice")).toBeInViewport({ ratio: 1 });
  await openChannelTab(page, "members");
  await expect(page.getByTestId("conflict-notice")).toBeHidden();
  await openChannelTab(page, "settings");
  await page.getByTestId("conflict-keep").click();
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("channel-dialog")).toBeHidden();
  await expect(bensPage.getByTestId("conversation-topic")).toHaveText("Annas Thema");
});

test("the star is the first quick button and marks the channel as a favorite, in a narrow window too", async ({
  page,
  newSession,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  await expectConversation(page, main.name);
  await openAt(page, "members", "members");
  const buttons = page.getByTestId("channel-quick-buttons");
  await expect(buttons.getByRole("button").first()).toHaveAttribute("data-testid", "conversation-favorite");
  const star = buttons.getByTestId("conversation-favorite");
  await expect(star).toHaveText("Favorit");
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await expect(star).toBeFocused();
  // The dialog stays; the sidebar and the star in the header follow behind it.
  await expectChannelTab(page, "members");
  await expect(namesIn(page.getByTestId("favorite-list"))).toHaveText([main.name]);
  const inHeader = page.getByTestId("conversation-header").getByTestId("conversation-favorite");
  await expect(inHeader).toHaveAttribute("aria-pressed", "true");

  // The header of a narrow window has no star, the dialog keeps its own.
  await page.setViewportSize({ width: 400, height: 720 });
  await expect(inHeader).toHaveCount(0);
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-dialog")).toBeHidden();
  await openChannelMenu(page);
  await expect(page.getByTestId("conversation-menu-favorite")).toHaveAttribute("data-favorite", "false");
});

test("the quick button for the notifications says the choice and opens the menu of the bell", async ({
  page,
  newSession,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  await expectConversation(page, main.name);
  await openAt(page, "members", "members");
  const level = page.getByTestId("channel-quick-buttons").getByTestId("notification-level");
  await expect(level).toHaveText("Nur Erwähnungen");
  await level.click();
  await page.getByTestId("notification-level-muted").click();
  await expect(level).toHaveText("Nichts (stumm)");
  // The dialog stays, and the bell in the header knows it as well.
  await expectChannelTab(page, "members");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-dialog")).toBeHidden();
  await expect(page.getByTestId("conversation-header").getByTestId("notification-level")).toHaveAttribute(
    "data-level",
    "muted",
  );
});

test("the tabs stay in place and in view while one changes between them and scrolls", async ({ page, newSession }) => {
  await spaceWithTwo(page, newSession);
  await page.setViewportSize({ width: 1000, height: 560 });
  await openAt(page, "details", "settings");
  const tabs = page.getByTestId("channel-tabs");
  await expect.poll(() => page.getByTestId("channel-dialog").evaluate((node) => node.getAnimations().length)).toBe(0);
  const place = await tabs.boundingBox();
  await page.getByTestId("channel-retention-save").scrollIntoViewIfNeeded();
  await expect(tabs).toBeInViewport({ ratio: 1 });
  expect(await tabs.boundingBox()).toEqual(place);
  await expect(page.getByTestId("channel-settings-save")).toBeInViewport({ ratio: 1 });
  // Nothing of what scrolls shows between the title and the buttons above the tabs.
  const above = await page.getByTestId("channel-dialog").evaluate((dialog) => {
    const body = dialog.querySelector('[data-slot="dialog-body"]')?.getBoundingClientRect();
    const [x, y] = [(body?.left ?? 0) + 40, (body?.top ?? 0) + 1];
    return document.elementFromPoint(x, y)?.closest("[data-slot]")?.getAttribute("data-slot");
  });
  expect(above).toBe("dialog-top");
  for (const tab of ["members", "info", "workflows", "webhooks", "settings"] as const) {
    await openChannelTab(page, tab);
    expect(await tabs.boundingBox()).toEqual(place);
  }
  // A tab begins at its start.
  await expect(page.getByTestId("channel-setting-private")).toBeInViewport({ ratio: 1 });
});
