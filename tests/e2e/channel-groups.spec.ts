import type { Locator, Page, Route } from "@playwright/test";
import { apiError, cancelAlert, confirmAlert, createSpace, expectLayersClosed, signUp } from "./support/app.ts";
import {
  conversationLink,
  createChannel,
  expectConversation,
  joinChannel,
  openChannelMenu,
  openConversation,
  openDirect,
  ownMemberId,
  postMessages,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { pickEmoji } from "./support/interaction.ts";
import { newPerson } from "./support/keycloak.ts";

// Channel groups of one's own (docs/specification.md 3.24): each person sorts their channels into groups that nobody
// else sees; the menu is the way that always works, dragging is an addition.

/** A channel group in the sidebar, by its name. */
function group(page: Page, name: string): Locator {
  return page.locator(`[data-testid="channel-group"][data-name=${JSON.stringify(name)}]`);
}

/** The names of the channels in "Channels" or in a group, in their order. */
function names(section: Locator): Locator {
  return section.getByTestId("conversation-link-name");
}

/** Creates a group through the small form in the sidebar. */
async function createGroup(page: Page, name: string): Promise<void> {
  await page.getByTestId("create-channel-group").click();
  const form = page.getByTestId("channel-group-create");
  await form.getByTestId("channel-group-name-input").fill(name);
  await form.getByTestId("channel-group-submit").click();
  await expect(form).toHaveCount(0);
  await expect(group(page, name)).toBeVisible();
}

/** Opens "Move to group" in the menu of the open channel. */
async function openMoveToGroup(page: Page): Promise<Locator> {
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-group").click();
  const content = page.getByTestId("conversation-menu-group-content");
  await expect(content).toBeVisible();
  return content;
}

/**
 * Chooses an entry of "Move to group". The pointer crosses over to it as a hand moves it: one that jumps there in a
 * single step leaves the menu's entry without moving towards the submenu, and the submenu closes.
 */
async function choose(page: Page, entry: Locator): Promise<void> {
  const box = await entry.boundingBox();
  if (box === null) {
    throw new Error("the entry of the submenu is not shown");
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
  await entry.click();
}

/**
 * Moves the open channel into a group through its menu and waits until the server has it: the sidebar shows it at once,
 * and a reload before the answer would cut the request off.
 */
async function moveToGroup(page: Page, name: string): Promise<void> {
  const content = await openMoveToGroup(page);
  const placed = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      /\/channel-groups\/[^/]+\/channels\/[^/]+$/.test(new URL(response.url()).pathname),
  );
  await choose(
    page,
    content.locator(`[data-testid="conversation-menu-group-item"][data-name=${JSON.stringify(name)}]`),
  );
  await expect(page.getByTestId("conversation-menu-content")).toHaveCount(0);
  expect((await placed).ok()).toBe(true);
}

test("a person sorts channels into groups through the menu: every tab follows, a collapsed group sums up, and nobody else sees them", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const release = await createChannel(page, space, "release");
  const team = await createChannel(page, space, "team");
  await joinChannel(bensPage, space, release);
  await expect(conversationLink(page, "team")).toBeVisible();
  const channels = page.getByTestId("channel-list");

  // The name is checked as the server checks it, and what is wrong shows at the field.
  await page.getByTestId("create-channel-group").click();
  const form = page.getByTestId("channel-group-create");
  await form.getByTestId("channel-group-name-input").fill("x".repeat(81));
  await form.getByTestId("channel-group-submit").click();
  await expect(form.getByTestId("channel-group-name-error")).toHaveAttribute("data-code", "too_long");
  await expect(form.getByTestId("channel-group-name-input")).toHaveAttribute("aria-invalid", "true");
  await form.getByTestId("channel-group-cancel").click();
  await expect(form).toHaveCount(0);
  await expect(page.getByTestId("create-channel-group")).toBeFocused();

  // A new group is empty and says how channels get into it.
  await createGroup(page, "🚀 Release");
  const releaseGroup = group(page, "🚀 Release");
  await expect(releaseGroup.getByTestId("channel-group-empty")).toBeVisible();

  // "Move to group" puts the channel in, and it leaves "Channels".
  await openConversation(page, "release");
  await moveToGroup(page, "🚀 Release");
  await expect(names(releaseGroup)).toHaveText(["release"]);
  await expect(names(channels)).not.toContainText(["release"]);

  // Another tab of the same person shows the same and follows what changes there; "New group …" makes a group with the
  // channel in it, and focus goes back to the menu's button.
  const tab = await page.context().newPage();
  await tab.goto(`/s/${space.slug}/c/${team.id}`);
  await expectConversation(tab, "team");
  await expect(names(group(tab, "🚀 Release"))).toHaveText(["release"]);
  const menu = await openMoveToGroup(tab);
  await choose(tab, menu.getByTestId("conversation-menu-new-group"));
  const dialog = tab.getByTestId("channel-group-dialog");
  await dialog.getByTestId("channel-group-name-input").fill("☕ Team");
  // With a name typed, closing asks first.
  await tab.keyboard.press("Escape");
  await cancelAlert(tab);
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("channel-group-submit").click();
  await expect(dialog).toBeHidden();
  await expect(tab.getByTestId("conversation-menu")).toBeFocused();
  await expect(names(group(tab, "☕ Team"))).toHaveText(["team"]);
  await expect(names(group(page, "☕ Team"))).toHaveText(["team"]);
  // A channel the person is in counts as in a group in the menu as well.
  const again = await openMoveToGroup(tab);
  await expect(again.locator('[data-testid="conversation-menu-group-item"][data-name="☕ Team"]')).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await tab.keyboard.press("Escape");
  await tab.keyboard.press("Escape");
  await expect(tab.getByTestId("conversation-menu-content")).toHaveCount(0);

  // Collapsed, a group hides its channels and sums up what waits in them; the other tab and a reload keep it so.
  await openConversation(page, main.name);
  const toggle = releaseGroup.getByTestId("channel-group-toggle");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(releaseGroup.getByTestId("conversation-link")).toBeHidden();
  await expect(group(tab, "🚀 Release")).toHaveAttribute("data-collapsed", "true");
  await postMessages(bensPage, release, ["Version 2 ist fertig"]);
  await expect(releaseGroup.getByTestId("channel-group-unread")).toHaveText("1");
  await page.reload();
  await expect(releaseGroup).toHaveAttribute("data-collapsed", "true");
  await expect(releaseGroup.getByTestId("channel-group-unread")).toHaveText("1");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(releaseGroup.getByTestId("channel-group-unread")).toHaveCount(0);

  // Ben sees none of it.
  await expect(conversationLink(bensPage, "release")).toBeVisible();
  await expect(bensPage.getByTestId("channel-group")).toHaveCount(0);

  // "Remove from group" takes a channel back to "Channels".
  await openConversation(page, "team");
  const ungroup = await openMoveToGroup(page);
  await choose(page, ungroup.getByTestId("conversation-menu-ungroup"));
  await expect(names(channels)).toContainText(["team"]);
  await expect(group(page, "☕ Team").getByTestId("channel-group-empty")).toBeVisible();
  await expect(group(tab, "☕ Team").getByTestId("channel-group-empty")).toBeVisible();

  // Leaving a channel takes it out of its group.
  await openConversation(page, "release");
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-leave").click();
  await confirmAlert(page);
  await expect(releaseGroup.getByTestId("channel-group-empty")).toBeVisible();
  // It went out at the server as well: joined again, it is in no group.
  await joinChannel(page, space, release);
  await expect(names(channels)).toContainText(["release"]);
  await expect(releaseGroup.getByTestId("channel-group-empty")).toBeVisible();

  // Moved down through its menu, a group keeps focus on the menu's button.
  await releaseGroup.getByTestId("channel-group-menu").click();
  await page.getByTestId("channel-group-move-down").click();
  await expect(page.getByTestId("channel-group-name")).toHaveText(["☕ Team", "🚀 Release"]);
  await expect(releaseGroup.getByTestId("channel-group-menu")).toBeFocused();

  // Deleting a group asks first; focus stays in the sidebar, on one of its controls.
  await releaseGroup.getByTestId("channel-group-menu").click();
  await page.getByTestId("channel-group-delete").click();
  await confirmAlert(page);
  await expect(releaseGroup).toHaveCount(0);
  await expect(group(tab, "🚀 Release")).toHaveCount(0);
  await expect(page.getByTestId("conversation-nav").locator("a:focus, button:focus")).toHaveCount(1);
});

test("channels are dragged into a group, to their place in it, and back out", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await createChannel(page, space, "alpha");
  const beta = await createChannel(page, space, "beta");
  await expect(conversationLink(page, "beta")).toBeVisible();
  const channels = page.getByTestId("channel-list");
  // The form's button puts an emoji at the start of the name, in place of one that is there, and focus goes back to
  // the field. Escape in the picker closes the picker only.
  await page.getByTestId("create-channel-group").click();
  const form = page.getByTestId("channel-group-create");
  const name = form.getByTestId("channel-group-name-input");
  await name.fill("🧪 Projekte");
  await form.getByTestId("channel-group-emoji").click();
  await pickEmoji(page, "rakete", "🚀");
  await expect(name).toHaveValue("🚀 Projekte");
  await expect(name).toBeFocused();
  await form.getByTestId("channel-group-emoji").click();
  await expect(page.getByTestId("emoji-picker")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("emoji-picker")).toBeHidden();
  await expect(name).toHaveValue("🚀 Projekte");
  await form.getByTestId("channel-group-submit").click();
  await expect(form).toHaveCount(0);
  const projects = group(page, "🚀 Projekte");
  await expect(projects).toBeVisible();

  await conversationLink(page, "alpha").dragTo(projects.getByTestId("channel-group-empty"));
  await expect(names(projects)).toHaveText(["alpha"]);
  // Dropped on the upper half of an entry, a channel goes in before it.
  // The sidebar shows the place at once; the reload waits until the server has it.
  const placed = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" && new URL(response.url()).pathname.endsWith(`/channels/${beta.id}`),
  );
  await conversationLink(page, "beta").dragTo(conversationLink(page, "alpha"), { targetPosition: { x: 24, y: 4 } });
  await expect(names(projects)).toHaveText(["beta", "alpha"]);
  expect((await placed).ok()).toBe(true);
  await page.reload();
  await expect(names(projects)).toHaveText(["beta", "alpha"]);

  // Dropped on "Channels", it leaves the group; there the channels stand by name.
  await conversationLink(page, "beta").dragTo(channels);
  await expect(names(projects)).toHaveText(["alpha"]);
  await expect(names(channels)).toContainText(["beta"]);

  // The group's "+", reached with the keyboard, offers the channels that are not in it and puts the chosen one at the
  // group's end; focus goes back to the "+".
  const add = projects.getByTestId("channel-group-add");
  await add.focus();
  await page.keyboard.press("Enter");
  const offered = page.getByTestId("channel-group-add-content");
  const betaItem = offered.locator('[data-testid="channel-group-add-item"][data-name="beta"]');
  await expect(betaItem).toBeVisible();
  await expect(offered.locator('[data-testid="channel-group-add-item"][data-name="alpha"]')).toHaveCount(0);
  await betaItem.click();
  await expect(offered).toHaveCount(0);
  await expect(names(projects)).toHaveText(["alpha", "beta"]);
  await expect(names(channels)).not.toContainText(["beta"]);
  await expect(add).toBeFocused();

  // Deleting a group gives its channels back to "Channels".
  await projects.getByTestId("channel-group-menu").click();
  await page.getByTestId("channel-group-delete").click();
  await confirmAlert(page);
  await expect(projects).toHaveCount(0);
  await expect(names(channels)).toContainText(["alpha", "beta"]);
});

test("“Channels” and “Direktnachrichten” collapse and expand like a group, sum up what waits in them, and stay so after a reload", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(bensPage, space, [await ownMemberId(page, space)]);
  await expect(conversationLink(page, ben.name)).toBeVisible();
  await expect(conversationLink(page, main.name)).toBeVisible();
  await expect(page.getByTestId("nav-channels")).toBeVisible();
  const sections = {
    channels: page.getByTestId("channel-list-section"),
    directs: page.getByTestId("direct-list-section"),
  };
  const toggles = {
    channels: page.getByTestId("channel-list-toggle"),
    directs: page.getByTestId("direct-list-toggle"),
  };
  /** Clicks a section's heading and waits until the server has its state: a reload before that would cut it off. */
  async function toggle(section: keyof typeof sections, collapsed: boolean): Promise<void> {
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname.endsWith(`/sidebar-sections/${section}`),
    );
    await toggles[section].click();
    await expect(toggles[section]).toHaveAttribute("aria-expanded", String(!collapsed));
    await expect(sections[section]).toHaveAttribute("data-collapsed", String(collapsed));
    expect((await saved).ok()).toBe(true);
  }

  // Collapsed, a section hides its conversations and, like a group, sums up what waits in them.
  await expect(toggles.directs).toHaveAttribute("aria-expanded", "true");
  await toggle("directs", true);
  await expect(conversationLink(page, ben.name)).toBeHidden();
  await postMessages(bensPage, direct, ["Hast du kurz Zeit?"]);
  await expect(sections.directs.getByTestId("direct-list-unread")).toHaveText("1");
  await toggle("channels", true);
  await expect(conversationLink(page, main.name)).toBeHidden();
  await expect(page.getByTestId("nav-channels")).toBeHidden();

  // Another tab of the same person follows, and a reload keeps both collapsed.
  const tab = await page.context().newPage();
  await tab.goto(`/s/${space.slug}/c/${main.id}`);
  await expectConversation(tab, main.name);
  await expect(tab.getByTestId("direct-list-section")).toHaveAttribute("data-collapsed", "true");
  await expect(tab.getByTestId("channel-list-section")).toHaveAttribute("data-collapsed", "true");
  await page.reload();
  await expectConversation(page, main.name);
  await expect(sections.directs).toHaveAttribute("data-collapsed", "true");
  await expect(sections.channels).toHaveAttribute("data-collapsed", "true");
  await expect(sections.directs.getByTestId("direct-list-unread")).toHaveText("1");
  // Ben's sidebar is his own: his direct messages stay open, also after a reload.
  await bensPage.reload();
  await expect(bensPage.getByTestId("direct-list-section")).toHaveAttribute("data-collapsed", "false");
  await expect(bensPage.getByTestId("channel-list-section")).toHaveAttribute("data-collapsed", "false");

  // Expanded again, the conversations show and the sum goes; the other tab follows, and a reload keeps it so.
  await toggle("directs", false);
  await expect(conversationLink(page, ben.name)).toBeVisible();
  await expect(sections.directs.getByTestId("direct-list-unread")).toHaveCount(0);
  await toggle("channels", false);
  await expect(conversationLink(page, main.name)).toBeVisible();
  await expect(tab.getByTestId("direct-list-section")).toHaveAttribute("data-collapsed", "false");
  await expect(tab.getByTestId("channel-list-section")).toHaveAttribute("data-collapsed", "false");
  await page.reload();
  await expectConversation(page, main.name);
  await expect(sections.directs).toHaveAttribute("data-collapsed", "false");
  await expect(sections.channels).toHaveAttribute("data-collapsed", "false");
  await expect(conversationLink(page, ben.name)).toBeVisible();
});

test("without its groups the sidebar shows every channel in “Channels”: silently at an older server, otherwise with a way to try again", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await createChannel(page, space, "alpha");
  await expect(conversationLink(page, "alpha")).toBeVisible();
  await createGroup(page, "Projekte");
  await openConversation(page, "alpha");
  await moveToGroup(page, "Projekte");
  await expect(names(group(page, "Projekte"))).toHaveText(["alpha"]);
  const channels = page.getByTestId("channel-list");
  const groupsPath = /\/members\/[^/]+\/channel-groups$/;
  const groupList = (url: URL) => groupsPath.test(url.pathname);

  // A pod of the previous release lists the groups without the sections: their headings show without a button, and
  // "Channels" stays open even where the person has collapsed it.
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" && new URL(response.url()).pathname.endsWith("/sidebar-sections/channels"),
  );
  await page.getByTestId("channel-list-toggle").click();
  expect((await saved).ok()).toBe(true);
  await expect(page.getByTestId("channel-list-section")).toHaveAttribute("data-collapsed", "true");
  const withoutSections = async (route: Route) => {
    if (route.request().method() !== "GET") {
      return route.fallback();
    }
    const response = await route.fetch();
    const { sections: _, ...list } = await response.json();
    return route.fulfill({ response, json: list });
  };
  await page.route(groupList, withoutSections);
  await page.reload();
  await expect(names(group(page, "Projekte"))).toHaveText(["alpha"]);
  await expect(page.getByTestId("channel-list-section")).toHaveAttribute("data-collapsed", "false");
  await expect(page.getByTestId("channel-list-toggle")).toHaveCount(0);
  await expect(page.getByTestId("direct-list-toggle")).toHaveCount(0);
  await expect(page.getByTestId("channel-group-toggle")).toBeVisible();
  await page.unroute(groupList, withoutSections);
  await page.reload();
  await expect(page.getByTestId("channel-list-section")).toHaveAttribute("data-collapsed", "true");
  const expanded = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" && new URL(response.url()).pathname.endsWith("/sidebar-sections/channels"),
  );
  await page.getByTestId("channel-list-toggle").click();
  expect((await expanded).ok()).toBe(true);

  // With no channel at all, "Channels" offers to create one. A person always has the main channel, so the test takes
  // the channels out of the list: out of the start's part on a reload, and out of the list's own route.
  const conversationsPath = /\/spaces\/[^/]+\/conversations$/;
  const conversationList = (url: URL) => url.pathname === "/api/v1/bootstrap" || conversationsPath.test(url.pathname);
  type Listed = { items: { kind: string }[] };
  const onlyDirects = (list: Listed): Listed => ({
    ...list,
    items: list.items.filter((conversation) => !["public", "private"].includes(conversation.kind)),
  });
  // The lists on their way through the test: the reload waits for them, so that none is answered after it.
  let underWay = 0;
  const withoutChannels = async (route: Route) => {
    if (route.request().method() !== "GET") {
      return route.fallback();
    }
    underWay += 1;
    try {
      const response = await route.fetch();
      const body = await response.json();
      if (new URL(route.request().url()).pathname !== "/api/v1/bootstrap") {
        return await route.fulfill({ response, json: onlyDirects(body) });
      }
      const json =
        body.conversations === undefined ? body : { ...body, conversations: onlyDirects(body.conversations) };
      return await route.fulfill({ response, json });
    } finally {
      underWay -= 1;
    }
  };
  await page.route(conversationList, withoutChannels);
  // Not in a channel, which would be missing from the list.
  await page.goto(`/s/${space.slug}/members`);
  await expect(page.getByTestId("channel-list-empty")).toBeVisible();
  await page.getByTestId("channel-list-create").click();
  await expect(page.getByTestId("create-channel-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("create-channel-dialog")).toBeHidden();
  await expectLayersClosed(page);
  await expect.poll(() => underWay).toBe(0);
  await page.unroute(conversationList, withoutChannels);
  await page.reload();
  await expect(names(group(page, "Projekte"))).toHaveText(["alpha"]);
  await openConversation(page, "alpha");

  // A pod of the previous release does not know the routes (specification section 9).
  guard.allowStatus(404, groupsPath);
  const unknown = (route: Route) =>
    route.request().method() === "GET" ? route.fulfill(apiError(404, "not_found")) : route.fallback();
  await page.route(groupList, unknown);
  await page.reload();
  await expect(names(channels)).toContainText(["alpha"]);
  await expect(page.getByTestId("channel-group")).toHaveCount(0);
  await expect(page.getByTestId("create-channel-group")).toHaveCount(0);
  await expect(page.getByTestId("channel-groups-error")).toHaveCount(0);
  // Asked again there (joining a channel reloads the groups), the sidebar does not show them as failing meanwhile. The
  // held answer takes over before the immediate one goes, so that no request reaches the server in between.
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(groupList, async (route) => {
    if (route.request().method() !== "GET") {
      return route.fallback();
    }
    await held;
    // A newer load may have replaced this one meanwhile; the page no longer waits for it then.
    return route.fulfill(apiError(404, "not_found")).catch(() => undefined);
  });
  await page.unroute(groupList, unknown);
  const askedAgain = page.waitForRequest((request) => request.method() === "GET" && groupList(new URL(request.url())));
  await createChannel(page, space, "beta");
  await askedAgain;
  await expect(conversationLink(page, "beta")).toBeVisible();
  await expect(page.getByTestId("channel-groups-error")).toHaveCount(0);
  answer();
  await page.unroute(groupList);

  // Any other failure says so; trying again brings the groups, and focus goes from the button to them.
  guard.allowStatus(500, groupsPath);
  await page.route(groupList, (route) =>
    route.request().method() === "GET" ? route.fulfill(apiError(500, "internal")) : route.fallback(),
  );
  await page.reload();
  // The list is tried again a few times before the sidebar gives up.
  await expect(page.getByTestId("channel-groups-error")).toBeVisible({ timeout: 15_000 });
  await expect(names(channels)).toContainText(["alpha"]);
  await page.unroute(groupList);
  await page.getByTestId("channel-groups-retry").click();
  await expect(names(group(page, "Projekte"))).toHaveText(["alpha"]);
  await expect(page.getByTestId("channel-groups-error")).toHaveCount(0);
  await expect(group(page, "Projekte").getByTestId("channel-group-toggle")).toBeFocused();
});
