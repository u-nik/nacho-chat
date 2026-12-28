import type { Locator, Page } from "@playwright/test";
import {
  addMember,
  apiError,
  createSpace,
  expectInSpace,
  expectLayerEntry,
  expectLayersClosed,
  type SpaceSeed,
  signUp,
} from "./support/app.ts";
import {
  type Conversation,
  call,
  conversationLink,
  createChannel,
  editMessage,
  expectConversation,
  type Message,
  mainChannel,
  memberOption,
  messageAt,
  openConversation,
  openDirect,
  ownMemberId,
  postMessages,
  postReply,
  setNotificationLevel,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { createGroup } from "./support/groups.ts";
import { openThread, replyToBoth, thread } from "./support/interaction.ts";
import { newPerson, type Person } from "./support/person.ts";

// The list of all direct messages (docs/specification.md 3.6 and 3.16).

const LIST_PATH = /\/direct-conversations$/;
const CONVERSATIONS_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations$/;
const GROUPS_PATH = /^\/api\/v1\/spaces\/[^/]+\/groups$/;
const HOTKEY = "ControlOrMeta+Shift+D";

interface Trio {
  anna: Person;
  ben: Person;
  carla: Person;
  space: SpaceSeed;
  bensPage: Page;
  carlasPage: Page;
  withBen: Conversation;
  withCarla: Conversation;
}

/** Anna, Ben and Carla share a space, and Anna has a direct message with each of the others; hers with Carla is newer. */
async function spaceWithThree(page: Page, newSession: () => Promise<Page>): Promise<Trio> {
  const [anna, ben, carla] = [newPerson(), newPerson(), newPerson()];
  const [bensPage, carlasPage] = [await newSession(), await newSession()];
  await Promise.all([signUp(page, anna), signUp(bensPage, ben), signUp(carlasPage, carla)]);
  const space = await createSpace(page);
  await addMember(page, bensPage, space);
  await addMember(page, carlasPage, space);
  const withBen = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  const withCarla = await openDirect(page, space, [await ownMemberId(carlasPage, space)]);
  await postMessages(page, withBen, ["Hallo Ben"]);
  await postMessages(page, withCarla, ["Hallo Carla"]);
  return { anna, ben, carla, space, bensPage, carlasPage, withBen, withCarla };
}

function column(page: Page): Locator {
  return page.getByTestId("directs-column");
}

function entries(page: Page): Locator {
  return page.getByTestId("directs-entry");
}

function entryOf(page: Page, conversation: Conversation): Locator {
  return page.locator(`[data-testid="directs-entry"][data-conversation-id="${conversation.id}"]`);
}

/** The list shows these conversations, in this order from the top; whatever else there is comes after them. */
async function expectFirst(page: Page, ...conversations: Conversation[]): Promise<void> {
  for (const [index, conversation] of conversations.entries()) {
    await expect(entries(page).nth(index)).toHaveAttribute("data-conversation-id", conversation.id);
  }
}

/** Opens the list from the sidebar. */
async function openDirects(page: Page): Promise<void> {
  await page.getByTestId("nav-directs").click();
  await expect(column(page)).toBeVisible();
  await expect(page.getByTestId("space-sidebar")).toHaveCount(0);
  await expect(page.getByTestId("directs-list")).toBeVisible();
  // Off the list: the entry that led here was where one of the list may be now.
  await page.mouse.move(0, 0);
}

test("a message moves its conversation to the top without reloading; edited and deleted, it changes the entry", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, withBen, withCarla } = await spaceWithThree(page, newSession);
  await openDirects(page);
  // Nobody has written in the chat with oneself: it comes last and says what it is for.
  await expect(entries(page)).toHaveCount(3);
  await expectFirst(page, withCarla, withBen);
  await expect(entries(page).nth(2).getByTestId("directs-text")).toHaveText("Für deine Notizen, Links und Dateien");
  await expect(entries(page).nth(2).getByTestId("directs-time")).toHaveCount(0);
  // Beside the list stands the first conversation: none was open before.
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-conversation-id", withCarla.id);
  await expect(entryOf(page, withCarla)).toHaveAttribute("aria-current", "page");
  await expect(entryOf(page, withBen).getByTestId("directs-text")).toHaveText("Du: Hallo Ben");

  const annasId = await ownMemberId(page, space);
  const [first, second] = await postMessages(bensPage, withBen, ["Bis gleich", `**Kommst** du,\n<@${annasId}>?`]);
  await expectFirst(page, withBen, withCarla);
  const entry = entryOf(page, withBen);
  await expect(entry).toHaveAttribute("data-name", ben.name);
  await expect(entry).toHaveAttribute("data-unread", "2");
  await expect(entry).toHaveAttribute("data-mentions", "1");
  await expect(entry.getByTestId("directs-unread")).toHaveText("2");
  await expect(entry.getByTestId("directs-text")).toHaveText(/^Kommst du, @.+\?$/);
  await expect(entry.getByTestId("directs-time")).toHaveText(/^\d\d:\d\d$/);

  await editMessage(bensPage, withBen, second as Message, "Kommst du später?");
  await expect(entry.getByTestId("directs-text")).toHaveText("Kommst du später?");
  // A deleted message is not the last one: the one before it is, and the conversation stands at its time.
  const messages = `/api/v1/spaces/${withBen.spaceId}/conversations/${withBen.id}/messages`;
  await call(bensPage, "DELETE", `${messages}/${second?.id}`);
  await expect(entry.getByTestId("directs-text")).toHaveText("Bis gleich");
  await call(bensPage, "DELETE", `${messages}/${first?.id}`);
  await expect(entry.getByTestId("directs-text")).toHaveText("Du: Hallo Ben");
  await expectFirst(page, withCarla, withBen);
});

test("an entry names whom a new message mentions, also somebody who is not in the conversation", async ({
  page,
  newSession,
}) => {
  const { carla, space, bensPage, carlasPage, withBen } = await spaceWithThree(page, newSession);
  const group = await createGroup(page, withBen.spaceId, "kueche", "Küche");
  const carlasId = await ownMemberId(carlasPage, space);
  await openDirects(page);
  await expect(entryOf(page, withBen).getByTestId("directs-text")).toHaveText("Du: Hallo Ben");
  // The event names only the members of the conversation, and no group.
  await postMessages(bensPage, withBen, [`Frag <@${carlasId}> oder <@&${group.id}>`]);
  await expect(entryOf(page, withBen).getByTestId("directs-text")).toHaveText(`Frag @${carla.name} oder @kueche`);

  // On the page of a narrow window as well, where no sidebar has loaded the groups.
  await page.setViewportSize({ width: 400, height: 720 });
  const groups = page.waitForResponse((response) => GROUPS_PATH.test(new URL(response.url()).pathname));
  await page.goto(`/s/${space.slug}/directs`);
  await groups;
  await postMessages(bensPage, withBen, [`<@&${group.id}> oder <@${carlasId}>`]);
  await expect(entryOf(page, withBen).getByTestId("directs-text")).toHaveText(`@kueche oder @${carla.name}`);
});

test("without any direct message the view says so, wide and narrow", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  // Everybody has the chat with oneself: here the conversations come without it, also with the start of the page.
  const channelsOnly = (list: { items: { kind: string }[] }) => ({
    ...list,
    items: list.items.filter((conversation) => conversation.kind === "channel"),
  });
  await page.route(
    (url) => CONVERSATIONS_PATH.test(url.pathname) || url.pathname === "/api/v1/bootstrap",
    async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const json = "items" in body ? channelsOnly(body) : { ...body, conversations: channelsOnly(body.conversations) };
      await route.fulfill({ response, json });
    },
  );
  await page.goto(`/s/${space.slug}/directs`);
  await expect(page.getByTestId("directs")).toContainText("Noch keine Direktnachrichten");
  await expect(column(page).getByTestId("directs-empty")).toBeVisible();
  await page.setViewportSize({ width: 400, height: 720 });
  await expect(column(page)).toHaveCount(0);
  await expect(page.getByTestId("directs").getByTestId("directs-empty")).toBeVisible();
});

test("what is said between the start of the page and its connection is in the list", async ({ page, newSession }) => {
  const { space, bensPage, withBen, withCarla } = await spaceWithThree(page, newSession);
  const late = await page.context().newPage();
  let connect = () => {};
  const held = new Promise<void>((resolve) => {
    connect = resolve;
  });
  await late.routeWebSocket(/\/ws$/, async (socket) => {
    await held;
    socket.connectToServer();
  });
  await late.goto(`/s/${space.slug}/c/${withCarla.id}?directs=all`);
  await expectFirst(late, withCarla, withBen);
  await expect(late.getByTestId("connection-status")).not.toHaveAttribute("data-status", "open");
  await postMessages(bensPage, withBen, ["Noch vor der Verbindung"]);
  await expect(entryOf(late, withBen).getByTestId("directs-text")).toHaveText("Du: Hallo Ben");
  connect();
  await expect(entryOf(late, withBen).getByTestId("directs-text")).toHaveText("Noch vor der Verbindung");
  await expectFirst(late, withBen, withCarla);
});

test("a reply counts only if it goes to the conversation as well; a group names the author", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, carlasPage, withBen } = await spaceWithThree(page, newSession);
  const group = await openDirect(page, space, [
    await ownMemberId(bensPage, space),
    await ownMemberId(carlasPage, space),
  ]);
  const [root] = await postMessages(bensPage, group, ["Wer kocht?"]);
  await openDirects(page);
  const entry = entryOf(page, group);
  await expect(entry.getByTestId("directs-text")).toHaveText(`${ben.name}: Wer kocht?`);

  await entry.click();
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-conversation-id", group.id);
  await page.mouse.move(0, 0);
  await postReply(bensPage, group, root as Message, "Nur im Thread");
  await postMessages(bensPage, withBen, ["Etwas anderes"]);
  await expectFirst(page, withBen, group);
  await expect(entry.getByTestId("directs-text")).toHaveText(`${ben.name}: Wer kocht?`);
  await openThread(page, messageAt(page, 1));
  // The thread stands beside the conversation, and the list stays.
  await expect(column(page)).toBeVisible();
  await replyToBoth(page, "Ich koche");
  await page.mouse.move(0, 0);
  await expect(entry.getByTestId("directs-text")).toHaveText("Du: Ich koche");
  await expectFirst(page, group, withBen);
});

test("whoever has the list in hand keeps every entry where it is", async ({ page, newSession }) => {
  const { bensPage, withBen, withCarla } = await spaceWithThree(page, newSession);
  await openDirects(page);
  await expectFirst(page, withCarla, withBen);

  await entryOf(page, withCarla).hover();
  await postMessages(bensPage, withBen, ["Ich zuerst"]);
  // Its text is new, its place is not, until the pointer has left the list.
  await expect(entryOf(page, withBen).getByTestId("directs-text")).toHaveText("Ich zuerst");
  await expectFirst(page, withCarla, withBen);
  await page.mouse.move(0, 0);
  await expectFirst(page, withBen, withCarla);

  // The same by keyboard, until focus has left it.
  await page.getByTestId("directs-search").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(entryOf(page, withCarla)).toBeFocused();
  await postMessages(page, withCarla, ["Und jetzt ich"]);
  await expect(entryOf(page, withCarla).getByTestId("directs-text")).toHaveText("Du: Und jetzt ich");
  await expectFirst(page, withBen, withCarla);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("directs-search")).toBeFocused();
  await expectFirst(page, withCarla, withBen);
});

test("'Unread only' leaves what reports something, a muted conversation only with a mention", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, carlasPage, withBen, withCarla } = await spaceWithThree(page, newSession);
  const link = page.getByTestId("nav-directs");
  await expect(link).toHaveAttribute("data-unread", "0");
  await openConversation(page, (await mainChannel(page, space)).name);
  await postMessages(bensPage, withBen, ["Eins", "Zwei"]);
  // The entry of the sidebar counts like the collapsed section, semibold.
  await expect(link).toHaveAttribute("data-unread", "2");
  await expect(link.getByTestId("directs-link-unread")).toHaveText("2");
  await expect(link).toHaveCSS("font-weight", "600");
  await setNotificationLevel(page, withCarla, "muted");
  await postMessages(carlasPage, withCarla, ["Still"]);
  await expect(conversationLink(page, await nameOf(page, withCarla))).toHaveAttribute("data-muted", "true");
  await expect(link).toHaveAttribute("data-unread", "2");

  await openDirects(page);
  // Beside the list stands the direct message opened last; there was none, so the first of the list: it is read.
  await expect(entryOf(page, withCarla)).toHaveAttribute("aria-current", "page");
  await entryOf(page, withBen).click();
  await expect(entryOf(page, withBen)).toHaveAttribute("data-unread", "0");
  await page.getByTestId("directs-unread-only").click();
  await expect(page).toHaveURL(/[?&]directs=unread/);
  // The open conversation stays, although it is read by now.
  await expect(entries(page)).toHaveCount(1);
  await expectFirst(page, withBen);

  await postMessages(carlasPage, withCarla, ["Immer noch still"]);
  await expect.poll(() => unreadOf(page, withCarla)).toBeGreaterThan(0);
  await expect(entries(page)).toHaveCount(1);
  await postMessages(carlasPage, withCarla, [`<@${await ownMemberId(page, space)}> dringend`]);
  await expect(entryOf(page, withCarla)).toHaveAttribute("data-mentions", "1");
  await expectFirst(page, withCarla, withBen);

  // Opened, it is read and stays while it is open; the one before it goes.
  await entryOf(page, withCarla).click();
  await page.mouse.move(0, 0);
  await expect(entryOf(page, withBen)).toHaveCount(0);
  await expect(entryOf(page, withCarla)).toHaveAttribute("data-mentions", "0");
  await expectFirst(page, withCarla);
});

/** How much of the conversation the person of the page has not read, as the server counts it. */
async function unreadOf(page: Page, conversation: Conversation): Promise<number> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}`;
  const { membership } = await call<{ membership: { unreadCount: number } }>(page, "GET", path);
  return membership.unreadCount;
}

/** The name under which the sidebar lists a direct message. */
async function nameOf(page: Page, conversation: Conversation): Promise<string> {
  const link = page.locator(`[data-testid="conversation-link"][data-conversation-id="${conversation.id}"]`);
  return (await link.getAttribute("data-name")) ?? "";
}

test("the search narrows by name, and whom it does not find gets a new direct message", async ({
  page,
  newSession,
}) => {
  const { ben, carla, withBen, withCarla } = await spaceWithThree(page, newSession);
  await openDirects(page);
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-conversation-id", withCarla.id);
  const search = page.getByTestId("directs-search");
  await search.fill(ben.name.toUpperCase());
  await expect(entries(page)).toHaveCount(1);
  await expectFirst(page, withBen);
  await search.press("Enter");
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-conversation-id", withBen.id);
  // Whoever opens it by keyboard writes on there; the search stays.
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(search).toHaveValue(ben.name.toUpperCase());
  await expect(entries(page)).toHaveCount(1);

  // Both names together are in no conversation yet.
  await search.fill(`${ben.name} ${carla.name}`);
  await expect(page.getByTestId("directs-no-match")).toBeVisible();
  await expect(entries(page)).toHaveCount(0);
  await page.getByTestId("directs-no-match-new").click();
  const dialog = page.getByTestId("new-direct-dialog");
  for (const person of [ben, carla]) {
    await dialog.getByTestId("member-search").fill(person.name);
    await memberOption(page, person).click();
  }
  await page.getByTestId("new-direct-submit").click();
  await expect(dialog).toBeHidden();
  await expect(column(page)).toBeVisible();
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page).first()).toHaveAttribute("aria-current", "page");
  await expect(entries(page).first().getByTestId("directs-text")).toHaveText("Keine Nachrichten");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(entries(page)).toHaveCount(4);
  // It was created last, and nothing was said since.
  await expect(entries(page).first()).toHaveAttribute("aria-current", "page");
});

test("the list survives a reload and the way back; a permalink leaves it", async ({ page, newSession }) => {
  const { space, carla, withBen, withCarla } = await spaceWithThree(page, newSession);
  const [linked] = await postMessages(page, withCarla, ["Dorthin führt der Link"]);
  await openDirects(page);
  await expect(page).toHaveURL(new RegExp(`/s/${space.slug}/c/${withCarla.id}\\?directs=all$`));
  await entryOf(page, withBen).click();
  await expect(page).toHaveURL(new RegExp(`/s/${space.slug}/c/${withBen.id}\\?directs=all$`));
  await page.reload();
  await expect(column(page)).toBeVisible();
  await expect(entryOf(page, withBen)).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(entryOf(page, withCarla)).toHaveAttribute("aria-current", "page");
  // The entry says so before the conversation is there.
  await expectConversation(page, carla.name);
  await expect(column(page)).toBeVisible();

  // A thread comes and goes beside the conversation, also after the choice has changed in between.
  await openThread(page, messageAt(page, 1));
  await expect(column(page)).toBeVisible();
  await page.getByTestId("directs-unread-only").click();
  await expect(thread(page)).toBeVisible();
  await page.getByTestId("thread-close").click();
  await expect(thread(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\?directs=unread$/);

  // Back to the sidebar the conversation stays open; so it does on the way to the list again.
  await page.getByTestId("directs-back").click();
  await expectInSpace(page, space);
  await expectConversation(page, carla.name);
  await expect(page).toHaveURL(new RegExp(`/c/${withCarla.id}$`));
  await page.getByTestId("nav-directs").click();
  await expect(column(page)).toBeVisible();
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-conversation-id", withCarla.id);
  await page.goBack();
  await expect(page.getByTestId("space-sidebar")).toBeVisible();
  await page.goForward();
  await expect(column(page)).toBeVisible();

  await page.goto(linked?.permalink ?? "");
  await expectConversation(page, carla.name);
  await expect(messageAt(page, linked?.seq ?? 0)).toHaveAttribute("data-anchor", "true");
  await expect(page.getByTestId("space-sidebar")).toBeVisible();
  await expect(column(page)).toHaveCount(0);
});

test("by keyboard alone: the shortcut opens the list, the arrows lead through it, and Alt with them past it", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, withBen, withCarla } = await spaceWithThree(page, newSession);
  await createChannel(page, space, "zuletzt");
  await openConversation(page, "zuletzt");
  await page.getByTestId("composer-input").focus();
  await page.keyboard.press(HOTKEY);
  await expect(column(page)).toBeVisible();
  const search = page.getByTestId("directs-search");
  await expect(search).toBeFocused();
  await expect(entryOf(page, withCarla)).toHaveAttribute("aria-current", "page");

  // Down to the first entry and on, up again into the field; from there up to the last.
  await page.keyboard.press("ArrowDown");
  await expect(entryOf(page, withCarla)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(entryOf(page, withBen)).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowUp");
  await expect(search).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(entries(page).last()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-conversation-id", withBen.id);
  await expect(page.getByTestId("composer-input")).toBeFocused();

  // The shortcuts for the next conversation follow the list as it stands here, not the sidebar, and it stays.
  await page.keyboard.press("Alt+ArrowUp");
  await expect(entryOf(page, withCarla)).toHaveAttribute("aria-current", "page");
  await postMessages(bensPage, withBen, ["Lies mich"]);
  await expectFirst(page, withBen, withCarla);
  await expect(entryOf(page, withBen)).toHaveAttribute("data-unread", "1");
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(entryOf(page, withBen)).toHaveAttribute("aria-current", "page");
  await expect(column(page)).toBeVisible();

  // Once more, the shortcut leads into the field; the way back leads to the entry of the sidebar.
  await page.keyboard.press(HOTKEY);
  await expect(search).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("directs-back")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nav-directs")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("directs-back")).toBeFocused();
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-conversation-id", withBen.id);
});

test("in a narrow window the list is a page of its own, and the way back leads to the same place in it", async ({
  page,
  newSession,
}) => {
  const { space, ben, carla, bensPage, carlasPage, withBen, withCarla } = await spaceWithThree(page, newSession);
  await openDirect(page, space, [await ownMemberId(bensPage, space), await ownMemberId(carlasPage, space)]);
  await page.setViewportSize({ width: 400, height: 420 });
  await page.keyboard.press(HOTKEY);
  await expect(page).toHaveURL(new RegExp(`/s/${space.slug}/directs$`));
  const view = page.getByTestId("directs");
  await expect(view).toBeVisible();
  await expect(column(page)).toHaveCount(0);
  await expect(entries(page)).toHaveCount(4);
  await expect(page.getByTestId("directs-search")).toBeFocused();

  // The last entry is out of sight; after its conversation the list stands there again.
  const last = entries(page).last();
  await last.scrollIntoViewIfNeeded();
  const top = await view.evaluate((element) => element.scrollTop);
  expect(top).toBeGreaterThan(0);
  await last.click();
  await expect(page.getByTestId("message-history")).toHaveAttribute("data-ready", "true");
  await expect(view).toHaveCount(0);
  await page.goBack();
  await expect(last).toBeInViewport();
  expect(await view.evaluate((element) => element.scrollTop)).toBe(top);

  // What was typed is there again as well.
  await page.getByTestId("directs-search").fill(ben.name);
  await entryOf(page, withBen).click();
  await expectConversation(page, ben.name);
  await page.goBack();
  await expect(page.getByTestId("directs-search")).toHaveValue(ben.name);
  // So it is after a new direct message, which opens over the list as well.
  await page.getByTestId("directs-search").fill(carla.name);
  await page.getByTestId("directs-new").click();
  await page.getByTestId("new-direct-dialog").getByTestId("member-search").fill(carla.name);
  await memberOption(page, carla).click();
  await page.getByTestId("new-direct-submit").click();
  await expectConversation(page, carla.name);
  await expect(page).toHaveURL(new RegExp(`/c/${withCarla.id}\\?directs=all$`));
  await page.goBack();
  await expect(page.getByTestId("directs-search")).toHaveValue(carla.name);
  await expect(entryOf(page, withBen)).toHaveCount(0);
  await page.getByTestId("directs-search").fill("");
  await entryOf(page, withBen).click();
  await expectConversation(page, ben.name);
  await page.goBack();
  await page.getByTestId("directs-unread-only").click();
  await expect(page).toHaveURL(/\/directs\?unread=true$/);
  await expect(page.getByTestId("directs-empty")).toBeVisible();
  // A dialog over the page closes with the way back.
  await page.getByTestId("directs-new").click();
  await expectLayerEntry(page);
  await page.goBack();
  await expect(page.getByTestId("new-direct-dialog")).toBeHidden();
  await expectLayersClosed(page);

  // In a wide window the list stands in the sidebar's place again, with the conversation opened last beside it.
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(column(page)).toHaveAttribute("data-view", "unread");
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-conversation-id", withBen.id);
  await expect(entryOf(page, withCarla)).toHaveCount(0);
});

test("what is typed in the search stays as it is when the window changes its width", async ({ page, newSession }) => {
  const { space, ben, carla, withBen, withCarla } = await spaceWithThree(page, newSession);
  const narrow = { width: 400, height: 720 };
  const wide = { width: 1280, height: 720 };
  const search = page.getByTestId("directs-search");
  await page.setViewportSize(narrow);
  await page.goto(`/s/${space.slug}/directs`);
  await search.fill(ben.name);
  await entryOf(page, withBen).click();
  await expectConversation(page, ben.name);
  await page.goBack();
  await expect(search).toHaveValue(ben.name);
  // Emptied since: what the way back brought does not come again.
  await search.fill("");
  await page.setViewportSize(wide);
  await expect(column(page)).toBeVisible();
  await expect(search).toHaveValue("");
  await expect(entries(page)).toHaveCount(3);

  await page.setViewportSize(narrow);
  await page.goto(`/s/${space.slug}/directs`);
  await search.fill(carla.name);
  await expect(entries(page)).toHaveCount(1);
  await page.setViewportSize(wide);
  await expect(column(page)).toBeVisible();
  await expect(search).toHaveValue(carla.name);
  await expect(entries(page)).toHaveCount(1);
  await expectFirst(page, withCarla);

  // The same after the person has gone on with the list still there: to its conversation, and into a dialog and back.
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-conversation-id", withBen.id);
  await entryOf(page, withCarla).click();
  await expectConversation(page, carla.name);
  await page.setViewportSize(narrow);
  await expect(column(page)).toHaveCount(0);
  await page.setViewportSize(wide);
  await expect(search).toHaveValue(carla.name);
  await page.setViewportSize(narrow);
  await page.goto(`/s/${space.slug}/directs`);
  await search.fill(carla.name);
  await page.getByTestId("directs-new").click();
  await expectLayerEntry(page);
  await page.goBack();
  await expectLayersClosed(page);
  await page.setViewportSize(wide);
  await expect(column(page)).toBeVisible();
  await expect(search).toHaveValue(carla.name);
});

test("what is typed while a conversation loads belongs to the list, which is still on screen", async ({
  page,
  newSession,
}) => {
  const { space, ben, withBen } = await spaceWithThree(page, newSession);
  await page.setViewportSize({ width: 400, height: 720 });
  await page.goto(`/s/${space.slug}/directs`);
  await expect(entryOf(page, withBen)).toBeVisible();
  const search = page.getByTestId("directs-search");
  await search.fill(ben.name);
  await expect(entries(page)).toHaveCount(1);
  // One more letter in the same moment as Enter: the address names the conversation by then, the list is still there.
  await search.evaluate((field: HTMLInputElement) => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    const typed = `${field.value} `;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, typed);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expectConversation(page, ben.name);
  await page.goBack();
  await expect(search).toHaveValue(`${ben.name} `);
});

/** The background of the entry that is open, once its transition is over. */
async function currentBackground(entry: Locator): Promise<string> {
  await expect(entry).toHaveAttribute("aria-current", "page");
  return entry.evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
    return getComputedStyle(node).backgroundColor;
  });
}

test("the list takes the colors of the navigation: Nacho's in light and dark, and one's own", async ({
  page,
  newSession,
}) => {
  const { space, withCarla } = await spaceWithThree(page, newSession);
  const memberId = await ownMemberId(page, space);
  const inSidebar = page.locator(`[data-testid="conversation-link"][data-conversation-id="${withCarla.id}"]`);
  await inSidebar.click();
  const light = await currentBackground(inSidebar);
  await openDirects(page);
  expect(await currentBackground(entryOf(page, withCarla))).toBe(light);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => currentBackground(entryOf(page, withCarla))).not.toBe(light);

  // Plum (apps/web/src/constants/themes.ts), also after a reload.
  const colors = { navigation: "#3b1a3e", selected: "#6a3a6e", accent: "#d9822b", background: "#ffffff" };
  await call(page, "PATCH", `/api/v1/spaces/${withCarla.spaceId}/members/${memberId}`, { colors });
  await page.reload();
  await expect.poll(() => currentBackground(entryOf(page, withCarla))).toBe("rgb(106, 58, 110)");
});

test("a list that does not load says so and is there on another try; the conversation opens all the same", async ({
  page,
  newSession,
  guard,
}) => {
  const { withBen, withCarla } = await spaceWithThree(page, newSession);
  guard.allowStatus(404, LIST_PATH);
  guard.allowConsole(/^ApiError: not_found/);
  const list = (url: URL) => LIST_PATH.test(url.pathname);
  await page.route(list, (route) => route.fulfill(apiError(404, "not_found")));
  await page.getByTestId("nav-directs").click();
  await expect(column(page)).toBeVisible();
  await expect(page.getByTestId("directs-error")).toBeVisible();
  // Without the last messages, the direct message created last stands beside it.
  await expect(page.getByTestId("conversation")).toHaveAttribute("data-conversation-id", withCarla.id);
  // The view is open all the same: the shortcut leads into its field, and the address stays.
  const address = page.url();
  await page.keyboard.press(HOTKEY);
  await expect(page.getByTestId("directs-search")).toBeFocused();
  await expect(page).toHaveURL(address);
  await page.unroute(list);
  await page.getByTestId("directs-retry").click();
  await expectFirst(page, withCarla, withBen);
});
