import type { Page } from "@playwright/test";
import { accessibilityProblems } from "./support/accessibility.ts";
import { apiError, confirmAlert, errorToast, openView } from "./support/app.ts";
import {
  addToChannel,
  call,
  conversationLink,
  createChannel,
  expectConversation,
  joinChannel,
  openChannelMenu,
  openConversation,
  openDirect,
  ownMemberId,
  postMessages,
  setNotificationLevel,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { addFavorite, channelGroup, groupInSidebar, loadWithoutFavorites, namesIn } from "./support/sidebar.ts";

// Favorites (docs/specification.md 3.24): a channel or a direct message with a star stands at the top of the person's
// own sidebar, and nowhere else in it.

const FAVORITE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/favorite$/;

/** Opens the conversation in a second tab of the same person. */
async function secondTab(page: Page, path: string, name: string): Promise<Page> {
  const tab = await page.context().newPage();
  await tab.goto(path);
  await expectConversation(tab, name);
  return tab;
}

/** Collapses or expands "Favorites" and waits until the server has it: a reload before that would cut it off. */
async function toggleFavorites(page: Page, collapsed: boolean): Promise<void> {
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" && new URL(response.url()).pathname.endsWith("/sidebar-sections/favorites"),
  );
  await page.getByTestId("favorite-list-toggle").click();
  await expect(page.getByTestId("favorite-list-toggle")).toHaveAttribute("aria-expanded", String(!collapsed));
  expect((await saved).ok()).toBe(true);
}

test("a channel with a star moves to “Favoriten” in every tab and returns to its place in its group; nobody else sees it", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const alpha = await createChannel(page, space, "alpha");
  const beta = await createChannel(page, space, "beta");
  const gamma = await createChannel(page, space, "gamma");
  await joinChannel(bensPage, space, alpha);
  await groupInSidebar(page, space, "Projekte", [gamma, alpha, beta]);
  const group = channelGroup(page, "Projekte");
  await expect(namesIn(group)).toHaveText(["gamma", "alpha", "beta"]);
  await openConversation(page, "alpha");
  const tab = await secondTab(page, `/s/${space.slug}/c/${alpha.id}`, "alpha");
  await expect(page.getByTestId("favorite-list-section")).toHaveCount(0);

  // The star stands before the name; it moves the channel in both tabs and shows there as set.
  const star = page.getByTestId("conversation-favorite");
  const name = await page.getByTestId("conversation-name").boundingBox();
  expect((await star.boundingBox())?.x).toBeLessThan(name?.x ?? 0);
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  for (const each of [page, tab]) {
    await expect(namesIn(each.getByTestId("favorite-list"))).toHaveText(["alpha"]);
    await expect(namesIn(channelGroup(each, "Projekte"))).toHaveText(["gamma", "beta"]);
    await expect(conversationLink(each, "alpha")).toHaveCount(1);
  }
  await expect(tab.getByTestId("conversation-favorite")).toHaveAttribute("aria-pressed", "true");
  // It stands above the groups.
  await expect(page.getByTestId("conversation-nav").locator("section").first()).toHaveAttribute(
    "data-testid",
    "favorite-list-section",
  );
  expect(await accessibilityProblems(page, '[data-testid="conversation-nav"]')).toEqual([]);
  expect(await accessibilityProblems(page, '[data-testid="conversation-header"]')).toEqual([]);
  await page.reload();
  await expectConversation(page, "alpha");
  await expect(namesIn(page.getByTestId("favorite-list"))).toHaveText(["alpha"]);

  // Ben, in the channel as well, has a star of his own; where he only looks in, there is none to set.
  await openConversation(bensPage, "alpha");
  await expect(bensPage.getByTestId("conversation-favorite")).toHaveAttribute("aria-pressed", "false");
  await expect(bensPage.getByTestId("favorite-list-section")).toHaveCount(0);
  await bensPage.goto(`/s/${space.slug}/c/${beta.id}`);
  await expect(bensPage.getByTestId("join-channel")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-favorite")).toHaveCount(0);

  // Taken back in the other tab, through the menu: the channel is back between the two.
  await openChannelMenu(tab);
  const entry = tab.getByTestId("conversation-menu-favorite");
  await expect(entry).toHaveAttribute("data-favorite", "true");
  await entry.click();
  for (const each of [page, tab]) {
    await expect(each.getByTestId("favorite-list-section")).toHaveCount(0);
    await expect(namesIn(channelGroup(each, "Projekte"))).toHaveText(["gamma", "alpha", "beta"]);
    await expect(each.getByTestId("conversation-favorite")).toHaveAttribute("aria-pressed", "false");
  }

  // A channel in no group comes from "Channels" and goes back there.
  await openConversation(page, main.name);
  await star.click();
  await expect(namesIn(page.getByTestId("favorite-list"))).toHaveText([main.name]);
  await expect(page.getByTestId("channel-list-empty")).toHaveAttribute("data-starred", "true");
  await star.click();
  await expect(namesIn(page.getByTestId("channel-list"))).toHaveText([main.name]);
});

test("a direct message gets its star by keyboard, moves in the other tab too, and stays in the list of all of them", async ({
  page,
  newSession,
  guard,
}) => {
  const { anna, ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await openConversation(page, ben.name);
  const tab = await secondTab(page, `/s/${space.slug}/c/${direct.id}`, ben.name);
  const directs = page.getByTestId("direct-list-section");
  const before = await namesIn(directs).allTextContents();
  expect(before).toHaveLength(2);

  const star = page.getByTestId("conversation-favorite");
  await star.focus();
  await page.keyboard.press("Space");
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await expect(star).toBeFocused();
  for (const each of [page, tab]) {
    await expect(namesIn(each.getByTestId("favorite-list"))).toHaveText([ben.name]);
    await expect(namesIn(each.getByTestId("direct-list"))).toHaveText(before.filter((name) => name !== ben.name));
  }
  // It looks as elsewhere: whom it is with, and whether that person is there.
  await expect(page.getByTestId("favorite-list").getByTestId("presence")).toHaveAttribute("data-status", "online");
  // Ben's own sidebar says nothing of it.
  await expect(conversationLink(bensPage, anna.name)).toBeVisible();
  await expect(bensPage.getByTestId("favorite-list-section")).toHaveCount(0);

  // The list of all direct messages holds it like before.
  await page.getByTestId("nav-directs").click();
  await expect(page.locator(`[data-testid="directs-entry"][data-conversation-id="${direct.id}"]`)).toBeVisible();
  await page.goBack();
  await expectConversation(page, ben.name);

  // The menu takes the star back, by keyboard as well; focus goes back to its button.
  const menu = page.getByTestId("conversation-menu");
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("conversation-menu-favorite")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeFocused();
  for (const each of [page, tab]) {
    await expect(each.getByTestId("favorite-list-section")).toHaveCount(0);
    await expect(namesIn(each.getByTestId("direct-list"))).toHaveText(before);
  }

  // Refused, the star stays as it was, and a notice says so.
  guard.allowStatus(500, FAVORITE_PATH);
  await page.route(
    (url) => FAVORITE_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(500, "internal")),
  );
  await star.click();
  await expect(errorToast(page, "internal")).toBeVisible();
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("favorite-list-section")).toHaveCount(0);

  // In a narrow window the star is only in the menu. Whoever was on it keeps their place in the header.
  await star.focus();
  await page.setViewportSize({ width: 400, height: 720 });
  await expect(star).toHaveCount(0);
  await expect(page.getByTestId("conversation-header").locator(":focus")).toHaveCount(1);
});

test("“Favoriten” stand by name before everything else for the shortcuts, sum up what is unread once collapsed, and are marked as read", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const direct = await openDirect(page, space, [bensId]);
  const first = await createChannel(page, space, "aaa");
  const last = await createChannel(page, space, "zzz");
  const quiet = await createChannel(page, space, "still");
  for (const channel of [first, last, quiet]) {
    await addToChannel(page, channel, bensId);
  }
  await setNotificationLevel(page, quiet, "muted");
  await openView(page, "channels");
  // From elsewhere, as another device sets them: the sidebar follows.
  for (const conversation of [last, direct, quiet, first]) {
    await addFavorite(page, conversation);
  }
  const list = page.getByTestId("favorite-list");
  await expect(namesIn(list)).toHaveText(["aaa", ben.name, "still", "zzz"]);
  await page.keyboard.press("Alt+ArrowDown");
  await expectConversation(page, "aaa");
  await page.keyboard.press("Alt+ArrowDown");
  await expectConversation(page, ben.name);

  // Collapsed, the section sums up by the rules of the others: a muted conversation counts only its mentions.
  await openView(page, "channels");
  await toggleFavorites(page, true);
  await expect(list).toBeHidden();
  await postMessages(bensPage, last, ["eins", "zwei"]);
  await postMessages(bensPage, direct, ["drei"]);
  await postMessages(bensPage, quiet, ["leise", `<@${await ownMemberId(page, space)}> schau mal`]);
  await postMessages(bensPage, main, ["vier"]);
  const section = page.getByTestId("favorite-list-section");
  await expect(section.getByTestId("favorite-list-unread")).toHaveText("3");
  await expect(section.getByTestId("favorite-list-mentions")).toHaveText("@1");
  const tab = await page.context().newPage();
  await tab.goto(page.url());
  await expect(tab.getByTestId("favorite-list-section")).toHaveAttribute("data-collapsed", "true");
  await page.reload();
  await expect(section).toHaveAttribute("data-collapsed", "true");
  await expect(section.getByTestId("favorite-list-unread")).toHaveText("3");

  // The shortcut skips what is collapsed, and with Shift reaches what is unread there.
  await page.keyboard.press("Alt+ArrowDown");
  await expectConversation(page, main.name);
  await openView(page, "channels");
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expectConversation(page, ben.name);
  await expect(section.getByTestId("favorite-list-unread")).toHaveText("2");

  await page.getByTestId("favorite-list-menu").click();
  await page.getByTestId("favorite-list-mark-read").click();
  await confirmAlert(page);
  await expect(section.getByTestId("favorite-list-unread")).toHaveCount(0);
  await expect(section.getByTestId("favorite-list-mentions")).toHaveCount(0);
  await toggleFavorites(page, false);
  await expect(namesIn(list)).toHaveText(["aaa", ben.name, "still", "zzz"]);

  // Another device takes back every star while the question is open, and the section goes: focus stays in the sidebar.
  await postMessages(bensPage, last, ["fünf"]);
  await page.getByTestId("favorite-list-menu").click();
  await page.getByTestId("favorite-list-mark-read").click();
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  for (const conversation of [last, direct, quiet, first]) {
    await call(page, "DELETE", `/api/v1/spaces/${main.spaceId}/conversations/${conversation.id}/favorite`);
  }
  await expect(section).toHaveCount(0);
  await page.getByTestId("alert-cancel").press("Enter");
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
  await expect(page.getByTestId("conversation-nav").locator(":focus")).toHaveCount(1);
});

test("a group keeps the places of its favorites: a channel dropped into it goes where the line shows, and an empty one says where they are", async ({
  page,
  newSession,
}) => {
  const { space, main } = await spaceWithTwo(page, newSession);
  const alpha = await createChannel(page, space, "alpha");
  const beta = await createChannel(page, space, "beta");
  const gamma = await createChannel(page, space, "gamma");
  await createChannel(page, space, "neu");
  await groupInSidebar(page, space, "Projekte", [alpha, beta, gamma]);
  await addFavorite(page, alpha);
  const group = channelGroup(page, "Projekte");
  await expect(namesIn(group)).toHaveText(["beta", "gamma"]);
  await expect(conversationLink(page, "neu")).toBeVisible();

  // Onto the upper half of "gamma": between the two that show, and after the hidden one.
  await conversationLink(page, "neu").dragTo(conversationLink(page, "gamma"), { targetPosition: { x: 24, y: 4 } });
  await expect(namesIn(group)).toHaveText(["beta", "neu", "gamma"]);
  // The "+" offers no favorite: it would not show here.
  await group.getByTestId("channel-group-add").focus();
  await page.keyboard.press("Enter");
  // The channel in no group, and the chat with oneself.
  const offered = page.getByTestId("channel-group-add-item");
  await expect(offered).toHaveCount(2);
  await expect(offered.first()).toHaveAttribute("data-name", main.name);
  await expect(offered.last()).toHaveAttribute("data-kind", "dm");
  await page.keyboard.press("Escape");
  await openConversation(page, "alpha");
  await page.getByTestId("conversation-favorite").click();
  await expect(namesIn(group)).toHaveText(["alpha", "beta", "neu", "gamma"]);

  // With all of its channels among the favorites, the group stays and says so.
  for (const name of ["alpha", "beta", "neu", "gamma"]) {
    await openConversation(page, name);
    await page.getByTestId("conversation-favorite").click();
    await expect(namesIn(page.getByTestId("favorite-list")).filter({ hasText: name })).toBeVisible();
  }
  await expect(group.getByTestId("channel-group-empty")).toHaveAttribute("data-starred", "true");
});

test("a direct message with a star leaves its group in every tab, with what it counts there, and returns to its place", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const direct = await openDirect(page, space, [bensId]);
  const alpha = await createChannel(page, space, "alpha");
  const beta = await createChannel(page, space, "beta");
  await addToChannel(page, alpha, bensId);
  await groupInSidebar(page, space, "Projekte", [alpha, direct, beta]);
  await openConversation(page, ben.name);
  const tab = await secondTab(page, `/s/${space.slug}/c/${direct.id}`, ben.name);
  for (const each of [page, tab]) {
    await expect(namesIn(channelGroup(each, "Projekte"))).toHaveText(["alpha", ben.name, "beta"]);
  }

  await page.getByTestId("conversation-favorite").click();
  for (const each of [page, tab]) {
    await expect(namesIn(each.getByTestId("favorite-list"))).toHaveText([ben.name]);
    await expect(namesIn(channelGroup(each, "Projekte"))).toHaveText(["alpha", "beta"]);
    await expect(conversationLink(each, ben.name)).toHaveCount(1);
  }
  // The "+" does not offer it: it would not show here.
  const group = channelGroup(page, "Projekte");
  await group.getByTestId("channel-group-add").focus();
  await page.keyboard.press("Enter");
  const offered = page.getByTestId("channel-group-add-item");
  await expect(offered.first()).toBeVisible();
  await expect(page.locator(`[data-testid="channel-group-add-item"][data-name="${ben.name}"]`)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(offered).toHaveCount(0);

  // The shortcuts pass it once, among the favorites.
  await openView(tab, "channels");
  await openView(page, "channels");
  for (const name of [ben.name, "alpha", "beta"]) {
    await page.keyboard.press("Alt+ArrowDown");
    await expectConversation(page, name);
  }

  // Collapsed, the group sums up what stands in it, and only that is marked as read there.
  await group.getByTestId("channel-group-toggle").click();
  for (const each of [page, tab]) {
    await expect(channelGroup(each, "Projekte")).toHaveAttribute("data-collapsed", "true");
  }
  await postMessages(bensPage, alpha, ["eins"]);
  await postMessages(bensPage, direct, ["zwei", "drei"]);
  await expect(conversationLink(page, ben.name)).toHaveAttribute("data-unread", "2");
  await expect(group.getByTestId("channel-group-unread")).toHaveText("1");
  await group.getByTestId("channel-group-menu").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("channel-group-mark-read").click();
  await confirmAlert(page);
  await expect(group.getByTestId("channel-group-unread")).toHaveCount(0);
  await expect(conversationLink(page, ben.name)).toHaveAttribute("data-unread", "2");

  // Another device takes the star back: it is at its place again, and the group counts it.
  await call(page, "DELETE", `/api/v1/spaces/${direct.spaceId}/conversations/${direct.id}/favorite`);
  for (const each of [page, tab]) {
    await expect(each.getByTestId("favorite-list-section")).toHaveCount(0);
    await expect(channelGroup(each, "Projekte").getByTestId("channel-group-unread")).toHaveText("2");
  }
  await group.getByTestId("channel-group-toggle").click();
  for (const each of [page, tab]) {
    await expect(channelGroup(each, "Projekte")).toHaveAttribute("data-collapsed", "false");
    await expect(namesIn(channelGroup(each, "Projekte"))).toHaveText(["alpha", ben.name, "beta"]);
  }
});

test("star and menu choose one after the other: a late answer to the first does not bring the star back", async ({
  page,
  newSession,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  await openConversation(page, main.name);
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked: string[] = [];
  await page.route(
    (url) => FAVORITE_PATH.test(url.pathname),
    async (route) => {
      const method = route.request().method();
      asked.push(method);
      const response = await route.fetch();
      if (method === "PUT") {
        await held;
      }
      await route.fulfill({ response });
    },
  );
  const star = page.getByTestId("conversation-favorite");
  await star.click();
  // What the server tells every tab is here before its answer.
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-favorite").click();
  await expect(page.getByTestId("conversation-menu-content")).toHaveCount(0);
  expect(asked).toEqual(["PUT"]);
  answer();
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("favorite-list-section")).toHaveCount(0);
  expect(asked).toEqual(["PUT", "DELETE"]);
  await page.unrouteAll({ behavior: "wait" });
});

test("from a server of the previous release there is no star to set, and nothing breaks", async ({
  page,
  newSession,
}) => {
  const { space, main } = await spaceWithTwo(page, newSession);
  await addFavorite(page, main);
  await expect(page.getByTestId("favorite-list-section")).toBeVisible();
  await loadWithoutFavorites(page);
  await page.goto(`/s/${space.slug}/c/${main.id}`);
  await expectConversation(page, main.name);
  await expect(namesIn(page.getByTestId("channel-list"))).toHaveText([main.name]);
  await expect(page.getByTestId("conversation-favorite")).toHaveCount(0);
  await openChannelMenu(page);
  await expect(page.getByTestId("conversation-menu-details")).toBeVisible();
  await expect(page.getByTestId("conversation-menu-favorite")).toHaveCount(0);
  // What is still being answered would fail the test when its page closes.
  await page.unrouteAll({ behavior: "wait" });
});
