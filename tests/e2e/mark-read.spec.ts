import type { Locator, Page } from "@playwright/test";
import {
  apiError,
  cancelAlert,
  confirmAlert,
  controlEvents,
  errorToast,
  openSpaceMenu,
  openView,
  railItem,
} from "./support/app.ts";
import {
  addToChannel,
  bodyAt,
  call,
  conversationLink,
  createChannel,
  messageAt,
  openChannelMenu,
  openDirect,
  openMessageMenu,
  ownMemberId,
  postMessages,
  postReply,
  readState,
  setNotificationLevel,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { addToGroup, createGroup } from "./support/groups.ts";
import { recordIn, shownIn, stillShownIn, wake, workerOf } from "./support/notifications.ts";
import { loadWithoutFavorites } from "./support/sidebar.ts";

// Marking as read without opening (docs/specification.md 3.13): the whole Space, a section of the sidebar, a
// conversation.

const READ_ALL_PATH = /^\/api\/v1\/spaces\/[^/]+\/read-all$/;
const LINKS_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/links$/;

/** The counters of a conversation in the sidebar: unread messages and mentions. */
async function expectCounted(page: Page, name: string, unread: number, mentions: number): Promise<void> {
  await expect(conversationLink(page, name)).toHaveAttribute("data-unread", String(unread));
  await expect(conversationLink(page, name)).toHaveAttribute("data-mentions", String(mentions));
}

/** The counters of a Space in the rail: unread messages, mentions and threads with new replies. */
async function expectRail(item: Locator, unread: number, mentions: number, threads: number): Promise<void> {
  await expect(item).toHaveAttribute("data-unread", String(unread));
  await expect(item).toHaveAttribute("data-mentions", String(mentions));
  await expect(item).toHaveAttribute("data-threads", String(threads));
}

/** The counter of "Activity" in the sidebar: the unread mentions in it. */
async function expectInActivity(page: Page, mentions: number): Promise<void> {
  await expect(page.getByTestId("nav-activity")).toHaveAttribute("data-unread", String(mentions));
}

test("one confirmed step, by keyboard, takes every counter of the Space to zero in every tab, a muted channel with a mention included", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const quiet = await createChannel(page, space, "quiet");
  await addToChannel(page, quiet, bensId);
  await setNotificationLevel(bensPage, quiet, "muted");
  // Ben looks at the members in two tabs: nothing is read by looking at it.
  await openView(bensPage, "members");
  const tab = await bensPage.context().newPage();
  await tab.goto(bensPage.url());
  await expect(tab.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  const tabs = [bensPage, tab];

  const [root] = await postMessages(bensPage, main, ["Wer kommt mit?"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  await postReply(page, main, root, "Ich");
  await postMessages(page, main, ["eins", `<@${bensId}> zwei`]);
  await postMessages(page, quiet, ["leise", `<@${bensId}> schau mal`]);
  for (const each of tabs) {
    await expectCounted(each, main.name, 2, 1);
    await expectCounted(each, "quiet", 0, 1);
    await expectRail(railItem(each, space.slug), 2, 2, 1);
    await expectInActivity(each, 1);
  }

  // The prompt starts on "Cancel": Enter there changes nothing, and focus goes back to the button of the menu.
  const menu = bensPage.getByTestId("space-menu");
  const entry = bensPage.getByTestId("space-mark-read");
  const prompt = bensPage.getByTestId("alert-dialog");
  const choose = async () => {
    await menu.press("Enter");
    await entry.press("Enter");
    await expect(prompt).toBeVisible();
    await expect(bensPage.getByTestId("alert-cancel")).toBeFocused();
  };
  await menu.focus();
  await choose();
  await bensPage.keyboard.press("Enter");
  await expect(prompt).toBeHidden();
  await expect(menu).toBeFocused();
  await expectRail(railItem(bensPage, space.slug), 2, 2, 1);

  await choose();
  await bensPage.keyboard.press("Tab");
  await expect(bensPage.getByTestId("alert-confirm")).toBeFocused();
  await bensPage.keyboard.press("Enter");
  await expect(prompt).toBeHidden();
  await expect(menu).toBeFocused();
  for (const each of tabs) {
    await expectCounted(each, main.name, 0, 0);
    await expectCounted(each, "quiet", 0, 0);
    await expectRail(railItem(each, space.slug), 0, 0, 0);
    await expect(each.getByTestId("nav-threads")).toHaveAttribute("data-unread", "0");
    await expectInActivity(each, 0);
  }
  await expect.poll(async () => (await readState(bensPage, quiet)).unreadCount).toBe(0);

  // Nothing is unread any more: neither the menu nor the shortcut offers it.
  await openSpaceMenu(bensPage);
  await expect(entry).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("space-menu-content")).toBeHidden();
  await bensPage.keyboard.press("ControlOrMeta+Alt+Shift+KeyR");
  await expect(prompt).toHaveCount(0);

  // What comes afterwards counts, and the shortcut asks like the menu.
  await postMessages(page, main, ["drei"]);
  for (const each of tabs) {
    await expectRail(railItem(each, space.slug), 1, 0, 0);
  }
  await bensPage.keyboard.press("ControlOrMeta+Alt+Shift+KeyR");
  await confirmAlert(bensPage);
  for (const each of tabs) {
    await expectRail(railItem(each, space.slug), 0, 0, 0);
  }
});

test("a group and a section of the sidebar are marked as read for themselves; if the server refuses, the counters come back", async ({
  page,
  newSession,
  guard,
}) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const release = await createChannel(page, space, "release");
  await addToChannel(page, release, bensId);
  const groupsPath = `/api/v1/spaces/${main.spaceId}/members/${bensId}/channel-groups`;
  const group = await call<{ id: string }>(bensPage, "POST", groupsPath, {
    name: "Projekte",
    conversationId: release.id,
  });
  const direct = await openDirect(page, space, [bensId]);
  await openView(bensPage, "members");
  await postMessages(page, release, ["eins"]);
  await postMessages(page, main, ["zwei", `<@${bensId}> drei`]);
  await postMessages(page, direct, ["vier"]);
  const rail = railItem(bensPage, space.slug);
  await expectRail(rail, 4, 1, 0);

  // The group: only what is in it.
  await bensPage.getByTestId("channel-group-menu").click();
  await bensPage.getByTestId("channel-group-mark-read").click();
  await confirmAlert(bensPage);
  await expectCounted(bensPage, "release", 0, 0);
  await expectRail(rail, 3, 1, 0);
  await bensPage.getByTestId("channel-group-menu").click();
  await expect(bensPage.getByTestId("channel-group-rename-item")).toBeVisible();
  await expect(bensPage.getByTestId("channel-group-mark-read")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");

  // Another device deletes the group while the question is open: focus goes to the first heading of the sidebar.
  await postMessages(page, release, ["zwei"]);
  await expectCounted(bensPage, "release", 1, 0);
  await bensPage.getByTestId("channel-group-menu").click();
  await bensPage.getByTestId("channel-group-mark-read").click();
  await expect(bensPage.getByTestId("alert-dialog")).toBeVisible();
  await call(bensPage, "DELETE", `${groupsPath}/${group.id}`);
  await expect(bensPage.getByTestId("channel-group")).toHaveCount(0);
  await bensPage.getByTestId("alert-cancel").press("Enter");
  await expect(bensPage.getByTestId("alert-dialog")).toBeHidden();
  await expect(bensPage.getByTestId("channel-list-toggle")).toBeFocused();
  await call(bensPage, "POST", `/api/v1/spaces/${main.spaceId}/read-all`, { conversationIds: [release.id] });
  await expectRail(rail, 3, 1, 0);

  // "Channels", with a server that refuses: what went at once comes back, and a notice says so.
  guard.allowStatus(500, READ_ALL_PATH);
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const refused = (url: URL) => READ_ALL_PATH.test(url.pathname);
  await bensPage.route(refused, async (route) => {
    await answered;
    await route.fulfill(apiError(500, "internal"));
  });
  const markChannels = async () => {
    await bensPage.getByTestId("channel-list-menu").click();
    await bensPage.getByTestId("channel-list-mark-read").click();
  };
  await markChannels();
  await cancelAlert(bensPage);
  await expectCounted(bensPage, main.name, 2, 1);
  await markChannels();
  await confirmAlert(bensPage);
  await expectCounted(bensPage, main.name, 0, 0);
  await expectRail(rail, 1, 0, 0);
  answer();
  await expect(errorToast(bensPage, "internal")).toBeVisible();
  await expectCounted(bensPage, main.name, 2, 1);
  await expectRail(rail, 3, 1, 0);
  await bensPage.unroute(refused);

  // Another device reads the section while the question is open, and the button of the menu goes: focus stays there.
  await markChannels();
  await expect(bensPage.getByTestId("alert-dialog")).toBeVisible();
  await call(bensPage, "POST", `/api/v1/spaces/${main.spaceId}/read-all`, { conversationIds: [main.id] });
  await expect(bensPage.getByTestId("channel-list-menu")).toHaveCount(0);
  await bensPage.getByTestId("alert-cancel").press("Enter");
  await expect(bensPage.getByTestId("alert-dialog")).toBeHidden();
  await expect(bensPage.getByTestId("channel-list-section").locator(":focus")).toHaveCount(1);
  await postMessages(page, main, ["fünf"]);

  // Without the refusal it stays read. The button of the menu goes; focus stays in the sidebar.
  await markChannels();
  await confirmAlert(bensPage);
  await expectCounted(bensPage, main.name, 0, 0);
  await expect(bensPage.getByTestId("channel-list-menu")).toHaveCount(0);
  await expect(bensPage.getByTestId("conversation-nav").locator(":focus")).toHaveCount(1);
  await expect.poll(async () => (await readState(bensPage, main)).unreadCount).toBe(0);
  // The direct messages were not asked for.
  await expectCounted(bensPage, anna.name, 1, 0);
  await expectRail(rail, 1, 0, 0);
  await bensPage.getByTestId("direct-list-menu").click();
  await bensPage.getByTestId("direct-list-mark-read").click();
  await confirmAlert(bensPage);
  await expectRail(rail, 0, 0, 0);
});

test("without a network marking as read fails at once, and nothing is marked later: what arrived meanwhile stays unread", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowConsole(/net::ERR_INTERNET_DISCONNECTED/);
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  await openView(bensPage, "members");
  await postMessages(page, main, ["eins", "zwei"]);
  const rail = railItem(bensPage, space.slug);
  await expectRail(rail, 2, 0, 0);

  await bensPage.context().setOffline(true);
  await openSpaceMenu(bensPage);
  await bensPage.getByTestId("space-mark-read").click();
  await confirmAlert(bensPage);
  await expect(errorToast(bensPage, "network")).toBeVisible();
  await expectRail(rail, 2, 0, 0);

  await postMessages(page, main, ["drei"]);
  await bensPage.context().setOffline(false);
  await expectRail(rail, 3, 0, 0);
  // A request that had waited for the network would go out before the lists reload.
  await bensPage.reload();
  await expectRail(rail, 3, 0, 0);
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 0, unreadCount: 3 });
});

test("a channel is marked as read from its menu without a question, and is read on from there", async ({
  page,
  newSession,
  guard,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);
  const entry = bensPage.getByTestId("conversation-menu-mark-read");
  const markUnread = async (seq: number) => {
    await openMessageMenu(bensPage, messageAt(bensPage, seq));
    await bensPage.getByTestId("message-mark-unread").click();
  };
  // Whether the menu of the section has shown since: it must not with every message Ben reads as it comes.
  await bensPage.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="channel-list-menu"]') !== null) {
        document.documentElement.dataset.sectionMenu = "shown";
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await postMessages(page, main, ["eins", "zwei", "drei"]);
  await expect(bodyAt(bensPage, 3)).toHaveText("drei");
  await expect(link).toHaveAttribute("data-unread", "0");
  await openChannelMenu(bensPage);
  await expect(bensPage.getByTestId("conversation-menu-members")).toBeVisible();
  await expect(entry).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.locator("html")).not.toHaveAttribute("data-section-menu", "shown");

  // Marked as unread, the state holds although Ben sees the end, also when he then chooses a later message.
  await markUnread(1);
  await expect(link).toHaveAttribute("data-unread", "3");
  await markUnread(3);
  await expect(link).toHaveAttribute("data-unread", "1");
  await postMessages(page, main, ["vier"]);
  await expect(bodyAt(bensPage, 4)).toHaveText("vier");
  await expect(bensPage.getByTestId("channel-list-menu")).toBeVisible();
  await expect(link).toHaveAttribute("data-unread", "2");

  // Nor does it go when the server refuses "Mark as read".
  guard.allowStatus(500, READ_ALL_PATH);
  const refused = (url: URL) => READ_ALL_PATH.test(url.pathname);
  await bensPage.route(refused, (route) => route.fulfill(apiError(500, "internal")));
  await openChannelMenu(bensPage);
  await entry.click();
  await expect(errorToast(bensPage, "internal")).toBeVisible();
  await postMessages(page, main, ["fünf"]);
  await expect(bodyAt(bensPage, 5)).toHaveText("fünf");
  // Longer than the page waits before it reports what is read (READ_STATE_DELAY_MS).
  await bensPage.waitForTimeout(1500);
  await expect(link).toHaveAttribute("data-unread", "3");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 2, unreadCount: 3 });
  await bensPage.unroute(refused);

  await openChannelMenu(bensPage);
  await entry.click();
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(bensPage.getByTestId("alert-dialog")).toHaveCount(0);
  await expect.poll(() => readState(bensPage, main)).toEqual({ lastReadSeq: 5, unreadCount: 0 });

  await postMessages(page, main, ["sechs"]);
  await expect(bodyAt(bensPage, 6)).toHaveText("sechs");
  await expect.poll(() => readState(bensPage, main)).toEqual({ lastReadSeq: 6, unreadCount: 0 });
  await expect(link).toHaveAttribute("data-unread", "0");
});

test("a channel in which only a followed thread is unread offers to be marked as read, with the thread", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const line = await controlEvents(bensPage);
  await bensPage.reload();
  const status = bensPage.getByTestId("connection-status");
  await expect(status).toHaveAttribute("data-status", "open");
  const [root] = await postMessages(bensPage, main, ["Wer kommt mit?"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  await postReply(page, main, root, "Ich");
  const summary = messageAt(bensPage, 1).getByTestId("thread-summary");
  const threads = bensPage.getByTestId("nav-threads");
  await expect(summary).toHaveAttribute("data-unread", "1");
  await expect(threads).toHaveAttribute("data-unread", "1");
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");

  // Also without the connection that would bring the event.
  await line.cut();
  await expect(status).not.toHaveAttribute("data-status", "open");
  await openChannelMenu(bensPage);
  await bensPage.getByTestId("conversation-menu-mark-read").click();
  await expect(summary).toHaveAttribute("data-unread", "0");
  await expect(threads).toHaveAttribute("data-unread", "0");
  await openChannelMenu(bensPage);
  await expect(bensPage.getByTestId("conversation-menu-members")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-menu-mark-read")).toHaveCount(0);
});

test("a mention that only the activity counts goes with the Space, at once, and stays listed there", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const design = await createGroup(page, main.spaceId, "design", "Design");
  await addToGroup(page, design, await ownMemberId(bensPage, space));
  const line = await controlEvents(bensPage);
  await openView(bensPage, "members");
  await bensPage.reload();
  const status = bensPage.getByTestId("connection-status");
  await expect(status).toHaveAttribute("data-status", "open");
  // A mention through a group in a thread Ben does not follow: neither the conversation nor "Threads" counts it.
  const [root] = await postMessages(page, main, ["Das neue Logo"]);
  if (root === undefined) {
    throw new Error("the root message was not stored");
  }
  const reply = await postReply(page, main, root, `<@&${design.id}> was meint ihr?`);
  await call(bensPage, "PUT", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/read-state`, {
    lastReadSeq: root.seq,
  });
  await expectRail(railItem(bensPage, space.slug), 0, 0, 0);
  await expectInActivity(bensPage, 1);

  const entry = bensPage.getByTestId("space-mark-read");
  const markAll = async () => {
    await openSpaceMenu(bensPage);
    await entry.click();
    await confirmAlert(bensPage);
  };
  // The server refuses it: the counter went at once and comes back.
  guard.allowStatus(500, READ_ALL_PATH);
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const refused = (url: URL) => READ_ALL_PATH.test(url.pathname);
  await bensPage.route(refused, async (route) => {
    await answered;
    await route.fulfill(apiError(500, "internal"));
  });
  await markAll();
  await expectInActivity(bensPage, 0);
  answer();
  await expect(errorToast(bensPage, "internal")).toBeVisible();
  await expectInActivity(bensPage, 1);
  await bensPage.unroute(refused);

  // Without the connection that would bring the event, the list in view follows as well.
  await bensPage.getByTestId("nav-activity").click();
  const listed = bensPage.locator(`[data-testid="activity-entry"][data-message-id="${reply.id}"]`);
  await expect(listed).toHaveAttribute("data-unread", "true");
  await line.cut();
  await expect(status).not.toHaveAttribute("data-status", "open");
  await markAll();
  await expectInActivity(bensPage, 0);
  await expect(listed).toHaveAttribute("data-unread", "false");
  await openSpaceMenu(bensPage);
  await expect(bensPage.getByTestId("space-menu-content")).toBeVisible();
  await expect(entry).toHaveCount(0);
});

test("a direct message is marked as read from its menu, also when neither its links nor the groups load", async ({
  page,
  newSession,
  guard,
}) => {
  const { anna, space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await postMessages(page, direct, ["eins", "zwei"]);
  const link = conversationLink(bensPage, anna.name);
  const menu = bensPage.getByTestId("conversation-menu");
  await link.click();
  await expect(bodyAt(bensPage, 2)).toHaveText("zwei");
  await expect(link).toHaveAttribute("data-unread", "0");
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await bensPage.getByTestId("message-mark-unread").click();
  await expect(link).toHaveAttribute("data-unread", "2");

  await openChannelMenu(bensPage);
  await bensPage.getByTestId("conversation-menu-mark-read").click();
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect.poll(async () => (await readState(bensPage, direct)).unreadCount).toBe(0);
  await openChannelMenu(bensPage);
  await expect(bensPage.getByTestId("conversation-menu-add-link")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-menu-mark-read")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");

  // Without the links and the groups, and from a pod that knows no favorites, the menu is there only for this entry: the
  // button goes with it, and focus stays in the header.
  await loadWithoutFavorites(bensPage);
  guard.allowStatus(500, LINKS_PATH);
  const groupsPath = /\/members\/[^/]+\/channel-groups$/;
  guard.allowStatus(404, groupsPath);
  await bensPage.route(
    (url) => groupsPath.test(url.pathname),
    (route) => route.fulfill(apiError(404, "not_found")),
  );
  await bensPage.route(
    (url) => LINKS_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(500, "internal")),
  );
  await bensPage.reload();
  await expect(bodyAt(bensPage, 2)).toHaveText("zwei");
  await expect(menu).toHaveCount(0);
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await bensPage.getByTestId("message-mark-unread").click();
  await expect(link).toHaveAttribute("data-unread", "2");
  await menu.press("Enter");
  await bensPage.getByTestId("conversation-menu-mark-read").press("Enter");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(menu).toHaveCount(0);
  await expect(bensPage.getByTestId("conversation-header").locator(":focus")).toHaveCount(1);
  // What is still being answered would fail the test when its page closes.
  await bensPage.unrouteAll({ behavior: "wait" });
});

test("the notifications of what was marked as read on another device close, the others stay", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const other = await createChannel(page, space, "other");
  await addToChannel(page, other, bensId);
  // Ben's connection runs through the test, which cuts it later.
  const line = await controlEvents(bensPage);
  await openView(bensPage, "members");
  await bensPage.reload();
  const status = bensPage.getByTestId("connection-status");
  await expect(status).toHaveAttribute("data-status", "open");
  const worker = await workerOf(bensPage);
  await recordIn(worker);
  // A device's first push shows only the newest notification; from the second on, each shows what is new.
  const said: string[] = [];
  for (const conversation of [main, other]) {
    const [message] = await postMessages(page, conversation, [`<@${bensId}> schau mal`]);
    said.push(message?.id ?? "");
    await expect
      .poll(async () => {
        await wake(worker);
        return (await shownIn(worker)).map((notification) => notification.tag);
      })
      .toContain(message?.id);
  }
  expect([...(await stillShownIn(worker))].sort()).toEqual([...said].sort());

  // Another device: only the request, not this page.
  await call(bensPage, "POST", `/api/v1/spaces/${main.spaceId}/read-all`, { conversationIds: [main.id] });
  await expect.poll(() => stillShownIn(worker)).toEqual([said[1]]);
  await expectCounted(bensPage, main.name, 0, 0);
  await expectCounted(bensPage, "other", 1, 1);

  // Without a connection the page hears nothing of it; once it is back, the worker looks again.
  await line.cut();
  await expect(status).not.toHaveAttribute("data-status", "open");
  await call(bensPage, "POST", `/api/v1/spaces/${main.spaceId}/read-all`, {});
  line.restore();
  await expect(status).toHaveAttribute("data-status", "open", { timeout: 30_000 });
  await expect.poll(() => stillShownIn(worker)).toEqual([]);
});
