import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { addMember, apiError, controlEvents, holdResponses, signUp } from "./support/app.ts";
import {
  type Conversation,
  call,
  createChannel,
  expectConversation,
  joinChannel,
  type Message,
  messageAt,
  numbered,
  openDirect,
  ownMemberId,
  postMessages,
  postReply,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { replyAt, thread } from "./support/interaction.ts";
import { newPerson } from "./support/person.ts";

// The activity (docs/specification.md 3.14): what concerned a member in a Space, in one list.

const ACTIVITY_PATH = /\/activity$/;
const VISIT_PATH = /\/activity\/visit$/;
const ENTRIES_PER_PAGE = 50;

/** The entries the page lists. */
function entries(page: Page): Locator {
  return page.getByTestId("activity-entry");
}

/** The entry of a message. */
function entryOf(page: Page, message: Message | undefined): Locator {
  return page.locator(`[data-testid="activity-entry"][data-message-id="${message?.id}"]`);
}

/** Opens the view from the sidebar. */
async function openActivity(page: Page): Promise<void> {
  await page.getByTestId("nav-activity").click();
  await expect(page.getByTestId("activity")).toBeVisible();
}

/** The counter of the sidebar entry: how many mentions of the person are unread. */
async function expectUnreadMentions(page: Page, count: number): Promise<void> {
  await expect(page.getByTestId("nav-activity")).toHaveAttribute("data-unread", String(count));
}

/** Reacts to a message as the person of the page, or takes the reaction back. */
async function react(
  page: Page,
  conversation: Conversation,
  message: Message | undefined,
  emoji: string,
  method: "PUT" | "DELETE" = "PUT",
): Promise<void> {
  const messages = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages`;
  await call(page, method, `${messages}/${message?.id}/reactions/${encodeURIComponent(emoji)}`);
}

/** Chooses for the person of the page what a conversation reports to them. */
async function setLevel(page: Page, conversation: Conversation, level: "all" | "mentions" | "muted"): Promise<void> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/notification-level`;
  await call(page, "PUT", path, { level });
}

/** The color a token of the design has at the moment. */
function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("div");
    probe.style.color = `var(--${name})`;
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  }, token);
}

test("a mention and a reaction appear without reloading and lead to their message", async ({ page, newSession }) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const [bens] = await postMessages(bensPage, main, ["Ich bringe den Kuchen mit"]);
  await expectUnreadMentions(bensPage, 0);
  await openActivity(bensPage);
  await expect(bensPage.getByTestId("activity-empty")).toBeVisible();

  const bensId = await ownMemberId(bensPage, space);
  const [mention] = await postMessages(page, main, [`<@${bensId}> schaust du mal?`]);
  await expect(entryOf(bensPage, mention)).toHaveAttribute("data-kind", "mention");
  await expect(entryOf(bensPage, mention)).toHaveAttribute("data-unread", "true");
  await expect(entryOf(bensPage, mention).getByTestId("activity-what")).toHaveText(`${anna.name} hat dich erwähnt`);
  await expect(entryOf(bensPage, mention).getByTestId("activity-place")).toHaveText(main.name);
  await expect(entryOf(bensPage, mention).getByTestId("activity-text")).toContainText("schaust du mal?");
  await expectUnreadMentions(bensPage, 1);
  await expect(bensPage.getByTestId("activity-unread")).toHaveText("1");

  // The reaction is the latest, and new since the person opened the view; it counts nowhere.
  await react(page, main, bens, "🎉");
  await expect(entries(bensPage)).toHaveCount(2);
  await expect(entries(bensPage).first()).toHaveAttribute("data-message-id", bens?.id ?? "");
  const reaction = entryOf(bensPage, bens);
  await expect(reaction).toHaveAttribute("data-kind", "reaction");
  await expect(reaction).toHaveAttribute("data-new", "true");
  await expect(reaction.getByTestId("activity-mark")).toHaveText("Neu");
  await expect(reaction.getByTestId("activity-what")).toHaveText(new RegExp(`^${anna.name} hat mit 🎉 reagiert$`));
  await expectUnreadMentions(bensPage, 1);
  // One's own reaction does not appear, neither to one's own message nor to somebody else's.
  await react(bensPage, main, bens, "🎂");
  await react(bensPage, main, mention, "👀");
  await react(page, main, bens, "🚀");
  await expect(reaction.getByTestId("activity-what")).toContainText("🚀");
  await expect(reaction.getByTestId("activity-what")).not.toContainText("🎂");
  await expect(entries(bensPage)).toHaveCount(2);

  // Taken back: it is gone again.
  await react(page, main, bens, "🎉", "DELETE");
  await react(page, main, bens, "🚀", "DELETE");
  await expect(entryOf(bensPage, bens)).toHaveCount(0);

  // The entry leads to its message; read, it neither counts nor carries the mark, but stays in the list.
  await entryOf(bensPage, mention).click();
  await expect(bensPage).toHaveURL(new RegExp(`/s/${space.slug}/c/${main.id}/m/${mention?.id}$`));
  await expect(messageAt(bensPage, mention?.seq ?? 0)).toHaveAttribute("data-anchor", "true");
  await expectUnreadMentions(bensPage, 0);
  await openActivity(bensPage);
  await expect(entryOf(bensPage, mention)).toHaveAttribute("data-unread", "false");
  await expect(entryOf(bensPage, mention).getByTestId("activity-mark")).toHaveCount(0);
});

test("the tabs and 'unread only' narrow the list, also after a reload", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  // Ben looks at another conversation, so that nothing here is read by being seen.
  await openActivity(bensPage);
  const bensId = await ownMemberId(bensPage, space);
  const [root] = await postMessages(bensPage, main, ["Wer kommt mit?"]);
  // Each entry has the time at which the server reported it, a moment after its message: the next one comes after that.
  const reply = await postReply(page, main, root as Message, "Ich!");
  await expect(entryOf(bensPage, reply)).toBeVisible();
  const [mention] = await postMessages(page, main, [`<@${bensId}> bis gleich`]);
  await expect(entryOf(bensPage, mention)).toBeVisible();
  const direct = await openDirect(page, space, [bensId]);
  const [secret] = await postMessages(page, direct, ["Unter uns"]);
  await expect(entryOf(bensPage, secret)).toBeVisible();
  await react(page, main, root, "👍");

  const listed = async (...messages: (Message | undefined)[]) => {
    await expect(entries(bensPage)).toHaveCount(messages.length);
    for (const [index, message] of messages.entries()) {
      await expect(entries(bensPage).nth(index)).toHaveAttribute("data-message-id", message?.id ?? "");
    }
  };
  await listed(root, secret, mention, reply);
  await expect(entryOf(bensPage, secret)).toHaveAttribute("data-kind", "direct");

  await bensPage.getByTestId("activity-tab-mentions").click();
  await listed(mention);
  await bensPage.getByTestId("activity-tab-threads").click();
  await listed(reply);
  await expect(entryOf(bensPage, reply)).toHaveAttribute("data-kind", "thread");
  // A reaction has no read state: there is no switch for it.
  await expect(bensPage.getByTestId("activity-unread-only")).toBeVisible();
  await bensPage.getByTestId("activity-tab-reactions").click();
  await listed(root);
  await expect(bensPage.getByTestId("activity-unread-only")).toHaveCount(0);

  await bensPage.getByTestId("activity-tab-all").click();
  await bensPage.getByTestId("activity-unread-only").click();
  await listed(secret, mention, reply);
  // Read on another device: it leaves the list without anybody touching it.
  await call(bensPage, "PUT", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/read-state`, {
    lastReadSeq: mention?.seq,
  });
  await listed(secret, reply);

  // The choice is in the URL.
  await bensPage.getByTestId("activity-tab-mentions").click();
  await expect(bensPage).toHaveURL(/\?show=mentions&unread=true$/);
  await bensPage.reload();
  await expect(bensPage.getByTestId("activity-tab-mentions")).toHaveAttribute("aria-selected", "true");
  await expect(bensPage.getByTestId("activity-unread-only")).toHaveAttribute("aria-checked", "true");
  await expect(bensPage.getByTestId("activity-empty")).toContainText("Nichts Ungelesenes");
  await bensPage.getByTestId("activity-unread-only").click();
  await listed(mention);

  // A reply opens its thread.
  await bensPage.getByTestId("activity-tab-threads").click();
  await entryOf(bensPage, reply).click();
  await expectConversation(bensPage, main.name);
  await expect(bensPage.getByTestId("thread")).toHaveAttribute("data-root-id", root?.id ?? "");
});

test("a reply that was sent to the channel as well opens its thread, where it is read", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await openActivity(bensPage);
  const [root] = await postMessages(bensPage, main, ["Wann treffen wir uns?"]);
  const messages = `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages`;
  const reply = await call<Message>(page, "POST", `${messages}/${root?.id}/replies`, {
    clientId: randomUUID(),
    body: "Um zehn",
    alsoInConversation: true,
  });
  const entry = entryOf(bensPage, reply);
  await expect(entry).toHaveAttribute("data-kind", "thread");
  await expect(entry).toHaveAttribute("data-unread", "true");
  await entry.click();
  await expect(thread(bensPage)).toHaveAttribute("data-root-id", root?.id ?? "");
  await expect(replyAt(bensPage, reply.seq)).toHaveAttribute("data-anchor", "true");
  // The page reports what is in view as read a moment later.
  const unread = `/api/v1/spaces/${main.spaceId}/activity?unread=true`;
  await expect.poll(async () => (await call<{ items: unknown[] }>(bensPage, "GET", unread)).items.length).toBe(0);
  await openActivity(bensPage);
  await expect(entry).toHaveAttribute("data-unread", "false");
});

test("what happened while the page was still connecting is there once it is connected", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const line = await controlEvents(bensPage);
  await line.cut();
  await bensPage.goto(`/s/${space.slug}/activity`);
  await expect(bensPage.getByTestId("activity-empty")).toBeVisible();
  await expectUnreadMentions(bensPage, 0);

  const [mention] = await postMessages(page, main, [`<@${await ownMemberId(bensPage, space)}> bist du da?`]);
  const counted = () =>
    call<{ mentionCount: number }>(bensPage, "GET", `/api/v1/spaces/${main.spaceId}/activity/unread`);
  await expect.poll(async () => (await counted()).mentionCount).toBe(1);
  await expect(bensPage.getByTestId("activity-empty")).toBeVisible();
  await expectUnreadMentions(bensPage, 0);

  line.restore();
  await expect(entryOf(bensPage, mention)).toBeVisible();
  await expectUnreadMentions(bensPage, 1);
});

test("reactions to a message are one entry, and new until the person has been here", async ({ page, newSession }) => {
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const [bens] = await postMessages(bensPage, main, ["Geschafft!"]);
  const others = [newPerson(), newPerson(), newPerson()];
  for (const [index, person] of others.entries()) {
    const session = await newSession();
    await signUp(session, person);
    await addMember(page, session, space);
    await react(session, main, bens, index === 0 ? "🎉" : "👍");
  }
  await react(page, main, bens, "👍");
  const visited = bensPage.waitForResponse((response) => VISIT_PATH.test(response.url()) && response.ok());
  await openActivity(bensPage);
  await expect(entries(bensPage)).toHaveCount(1);
  const what = entryOf(bensPage, bens).getByTestId("activity-what");
  // Whoever reacted last comes first, and more than three are not all named; the emoji are in the order of the message.
  await expect(what).toHaveText(
    new RegExp(`^${anna.name}, ${others[2]?.name} und 2 weitere haben mit 🎉 👍 reagiert$`),
  );
  await expect(what).not.toContainText(ben.name);
  await expect(entryOf(bensPage, bens)).toHaveAttribute("data-new", "true");
  await visited;

  // From the next visit on it is not new any more, on every device; a later one is.
  await bensPage.goto(`/s/${space.slug}/c/${main.id}`);
  await expectConversation(bensPage, main.name);
  await openActivity(bensPage);
  await expect(entryOf(bensPage, bens)).toHaveAttribute("data-new", "false");
  await expect(bensPage.getByTestId("activity-mark")).toHaveCount(0);
  await react(page, main, bens, "🚀");
  await expect(entryOf(bensPage, bens)).toHaveAttribute("data-new", "true");
});

test("what is muted, deleted or left behind is not listed", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const channel = await createChannel(page, space, "ausflug");
  await joinChannel(bensPage, space, channel);
  await openActivity(bensPage);
  const [bens] = await postMessages(bensPage, channel, ["Wer fährt?"]);
  await react(page, channel, bens, "🙋");
  const [there] = await postMessages(page, channel, [`<@${bensId}> du?`]);
  const [here, gone] = await postMessages(page, main, [`<@${bensId}> eins`, `<@${bensId}> zwei`]);
  await expect(entries(bensPage)).toHaveCount(4);
  await expectUnreadMentions(bensPage, 3);

  await setLevel(bensPage, channel, "muted");
  await expect(entries(bensPage)).toHaveCount(2);
  await expectUnreadMentions(bensPage, 2);
  await setLevel(bensPage, channel, "all");
  await expect(entryOf(bensPage, there)).toBeVisible();
  await expect(entryOf(bensPage, bens)).toBeVisible();
  await expectUnreadMentions(bensPage, 3);

  await call(page, "DELETE", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${gone?.id}`);
  await expect(entryOf(bensPage, gone)).toHaveCount(0);
  await expectUnreadMentions(bensPage, 2);
  await call(bensPage, "DELETE", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/members/${bensId}`);
  await expect(entries(bensPage)).toHaveCount(1);
  await expect(entryOf(bensPage, here)).toBeVisible();
  await expectUnreadMentions(bensPage, 1);
});

test("with the keyboard, the arrow keys lead through the list and Enter opens the message", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await bensPage.getByTestId("nav-activity").focus();
  await bensPage.keyboard.press("Enter");
  await expect(bensPage.getByTestId("activity-empty")).toBeVisible();
  const mentions: Message[] = [];
  for (const word of ["eins", "zwei", "drei"]) {
    const written = await postMessages(page, main, [`<@${bensId}> ${word}`]);
    mentions.push(...written);
    await expect(entries(bensPage)).toHaveCount(mentions.length);
  }
  const [first, second, third] = mentions;

  await entries(bensPage).first().focus();
  await bensPage.keyboard.press("ArrowUp");
  await expect(entryOf(bensPage, third)).toBeFocused();
  await bensPage.keyboard.press("ArrowDown");
  await expect(entryOf(bensPage, second)).toBeFocused();
  await bensPage.keyboard.press("End");
  await expect(entryOf(bensPage, first)).toBeFocused();
  await bensPage.keyboard.press("Home");
  await expect(entryOf(bensPage, third)).toBeFocused();

  // The focused entry is read on another device while only unread ones are listed: focus stays in the list.
  await bensPage.getByTestId("activity-unread-only").focus();
  await bensPage.keyboard.press("Space");
  await expect(bensPage.getByTestId("activity-unread-only")).toHaveAttribute("aria-checked", "true");
  await expect(entries(bensPage)).toHaveCount(3);
  await entryOf(bensPage, second).focus();
  await call(bensPage, "PUT", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/read-state`, {
    lastReadSeq: second?.seq,
  });
  await expect(entries(bensPage)).toHaveCount(1);
  const region = bensPage.getByTestId("activity-region");
  await expect.poll(() => region.evaluate((element) => element.contains(document.activeElement))).toBe(true);

  // The tabs with the arrow keys, as everywhere.
  await bensPage.getByTestId("activity-tab-all").focus();
  await bensPage.keyboard.press("ArrowRight");
  await expect(bensPage.getByTestId("activity-tab-mentions")).toHaveAttribute("aria-selected", "true");
  await expect(bensPage.getByTestId("activity-tab-mentions")).toBeFocused();
  await entryOf(bensPage, third).focus();
  await bensPage.keyboard.press("Enter");
  await expect(messageAt(bensPage, third?.seq ?? 0)).toHaveAttribute("data-anchor", "true");
});

test("an entry and its mark have their tokens, in light and dark", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  await openActivity(bensPage);
  const [mention] = await postMessages(page, main, [`<@${await ownMemberId(bensPage, space)}> schau mal`]);
  const entry = entryOf(bensPage, mention);
  const texts: string[] = [];
  for (const colorScheme of ["light", "dark"] as const) {
    await bensPage.emulateMedia({ colorScheme });
    const text = await tokenColor(bensPage, "foreground");
    texts.push(text);
    await expect(entry.getByTestId("activity-what")).toHaveCSS("color", text);
    await expect(entry.getByTestId("activity-text")).toHaveCSS("color", await tokenColor(bensPage, "muted"));
    await expect(bensPage.getByTestId("activity-list")).toHaveCSS(
      "border-top-color",
      await tokenColor(bensPage, "border"),
    );
    await expect(entry.getByTestId("activity-mark")).toBeVisible();
  }
  expect(texts[0]).not.toBe(texts[1]);
});

test("the view says that it loads and what went wrong, and loads older entries on request", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  const count = ENTRIES_PER_PAGE + 5;
  await postMessages(page, direct, numbered(count));
  // From here on nothing happens any more that would make the view load again by itself. In which order the entries of
  // messages sent right after each other are is up to when the server reported each.
  const onServer = async () => {
    const list = await call<{ items: { message: Message }[] }>(
      bensPage,
      "GET",
      `/api/v1/spaces/${main.spaceId}/activity?limit=100`,
    );
    return list.items.map((item) => item.message.id);
  };
  await expect.poll(async () => (await onServer()).length).toBe(count);
  await bensPage.reload();
  await expectConversation(bensPage, main.name);

  guard.allowStatus(400, ACTIVITY_PATH);
  await bensPage.route(ACTIVITY_PATH, (route) => route.fulfill(apiError(400, "invalid_request")));
  await openActivity(bensPage);
  const panel = bensPage.getByTestId("activity").getByTestId("error-panel");
  await expect(panel).toHaveAttribute("data-code", "invalid_request");
  await bensPage.unroute(ACTIVITY_PATH);
  const held = await holdResponses(bensPage, ACTIVITY_PATH);
  await panel.getByRole("button").click();
  await expect(bensPage.getByTestId("activity-pending")).toBeAttached();
  await held.release();
  await expect(entries(bensPage)).toHaveCount(ENTRIES_PER_PAGE);

  const list = bensPage.getByTestId("activity-list");
  await expect(list).toHaveAttribute("data-complete", "false");
  await bensPage.getByTestId("activity-more").click();
  await expect(list).toHaveAttribute("data-complete", "true");
  await expect(entries(bensPage)).toHaveCount(count);
  const shown = await entries(bensPage).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-message-id")));
  expect(shown).toEqual(await onServer());
  await expect(bensPage.getByTestId("activity-more")).toHaveCount(0);
});
