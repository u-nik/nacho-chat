import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { addMember, createSpace, type SpaceSeed, signUp } from "./app.ts";
import { newPerson, type Person } from "./person.ts";
import { expectField } from "./composer.ts";

const APP_ORIGIN = new URL(process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443").origin;

/** A conversation as the API returns it, as far as the tests need it. */
export interface Conversation {
  id: string;
  spaceId: string;
  name: string;
  etag: string;
  isMain: boolean;
}

/** A message as the API returns it, as far as the tests need it. */
export interface Message {
  id: string;
  seq: number;
  body: string;
  permalink: string;
}

/** The read state of the person in a conversation, as the server keeps it. */
export interface ReadState {
  lastReadSeq: number;
  unreadCount: number;
}

interface SpaceEntry {
  id: string;
  slug: string;
  membership: { memberId: string };
}

/**
 * A request to the API in the session of the page. It carries what the server expects from a writing request from the
 * browser. Tests use it to create what the UI does not create (yet) or what would take too long to type.
 */
export async function call<T>(page: Page, method: string, path: string, data?: unknown, etag?: string): Promise<T> {
  const response = await page.request.fetch(path, {
    method,
    headers: { Origin: APP_ORIGIN, "X-Nacho-Csrf": "1", ...(etag === undefined ? {} : { "If-Match": etag }) },
    ...(data === undefined ? {} : { data }),
  });
  expect(response.ok(), `${method} ${path} responds with ${response.status()}`).toBe(true);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

/** Changes settings of a Space, as its owner does it on their page. */
export async function changeSettings(owner: Page, spaceId: string, settings: Record<string, boolean>): Promise<void> {
  const { etag } = await call<{ etag: string }>(owner, "GET", `/api/v1/spaces/${spaceId}`);
  await call(owner, "PATCH", `/api/v1/spaces/${spaceId}`, { settings }, etag);
}

async function spaceEntry(page: Page, space: SpaceSeed): Promise<SpaceEntry> {
  const list = await call<{ items: SpaceEntry[] }>(page, "GET", "/api/v1/spaces?limit=100");
  const entry = list.items.find((candidate) => candidate.slug === space.slug);
  expect(entry, `${space.slug} is among the spaces of the person`).toBeDefined();
  return entry as SpaceEntry;
}

/** The member ID of the person of the page in this space. */
export async function ownMemberId(page: Page, space: SpaceSeed): Promise<string> {
  return (await spaceEntry(page, space)).membership.memberId;
}

/** The main channel of the space, which everyone belongs to. */
export async function mainChannel(page: Page, space: SpaceSeed): Promise<Conversation> {
  const { id } = await spaceEntry(page, space);
  const list = await call<{ items: Conversation[] }>(page, "GET", `/api/v1/spaces/${id}/conversations?limit=100`);
  const main = list.items.find((conversation) => conversation.isMain);
  expect(main, "the space has a main channel").toBeDefined();
  return { ...(main as Conversation), spaceId: id };
}

/** Creates a channel as the person of the page; afterwards they belong to it. */
export async function createChannel(
  page: Page,
  space: SpaceSeed,
  name: string,
  options: { private?: boolean; topic?: string; description?: string } = {},
): Promise<Conversation> {
  const { id } = await spaceEntry(page, space);
  const channel = await call<Conversation>(page, "POST", `/api/v1/spaces/${id}/channels`, { name, ...options });
  return { ...channel, spaceId: id };
}

/** What can be changed on a channel, as the API accepts it. */
export interface ChannelChanges {
  topic?: string;
  private?: boolean;
  default?: boolean;
  archived?: boolean;
  postingRestricted?: boolean;
  repliesRestricted?: boolean;
}

/** Changes a channel as the person of the page, on the version the server currently has. */
export async function changeChannel(page: Page, channel: Conversation, changes: ChannelChanges): Promise<void> {
  const path = `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}`;
  const current = await call<Conversation>(page, "GET", path);
  await call(page, "PATCH", path, changes, current.etag);
}

/** Archives a channel as the person of the page. */
export async function archiveChannel(page: Page, channel: Conversation): Promise<void> {
  await changeChannel(page, channel, { archived: true });
}

/** Opens the direct message with these members as the person of the page. */
export async function openDirect(page: Page, space: SpaceSeed, memberIds: string[]): Promise<Conversation> {
  const { id } = await spaceEntry(page, space);
  const direct = await call<Conversation>(page, "POST", `/api/v1/spaces/${id}/direct-conversations`, { memberIds });
  return { ...direct, spaceId: id };
}

/** Joins a public channel as the person of the page. */
export async function joinChannel(page: Page, space: SpaceSeed, channel: Conversation): Promise<void> {
  const memberId = await ownMemberId(page, space);
  await call(page, "PUT", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/members/${memberId}`);
}

/** Adds another member of the space to a channel as the person of the page. */
export async function addToChannel(page: Page, channel: Conversation, memberId: string): Promise<void> {
  await call(page, "PUT", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/members/${memberId}`);
}

/**
 * Deactivates a member of the space or brings them back as the person of the page, as an admin would do in another tab.
 */
export async function setMemberStatus(
  page: Page,
  space: SpaceSeed,
  memberId: string,
  status: "active" | "deactivated",
): Promise<void> {
  const { id } = await spaceEntry(page, space);
  await call(page, "PATCH", `/api/v1/spaces/${id}/members/${memberId}`, { status });
}

/** Removes a member from a channel as the person of the page. */
export async function removeFromChannel(page: Page, channel: Conversation, memberId: string): Promise<void> {
  await call(page, "DELETE", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/members/${memberId}`);
}

/** Changes the notifications of the conversation for the person of the page, as another device would do. */
export async function setNotificationLevel(
  page: Page,
  conversation: Conversation,
  level: "all" | "mentions" | "muted",
): Promise<void> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/notification-level`;
  await call(page, "PUT", path, { level });
}

/** Deletes a channel as the person of the page. */
export async function deleteChannel(page: Page, channel: Conversation): Promise<void> {
  await call(page, "DELETE", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}`);
}

/** Changes the text of one of their messages as the person of the page. */
export async function editMessage(
  page: Page,
  conversation: Conversation,
  message: Message,
  body: string,
): Promise<void> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages/${message.id}`;
  await call(page, "PATCH", path, { body });
}

/** Whether the conversation exists for the person of the page: otherwise the server responds with "not found". */
export async function conversationExists(page: Page, conversation: Conversation): Promise<boolean> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}`;
  const response = await page.request.get(path);
  expect([200, 404], `GET ${path} responds with ${response.status()}`).toContain(response.status());
  return response.status() === 200;
}

/** The read state of the person of the page in this conversation, fresh from the server. */
export async function readState(page: Page, conversation: Conversation): Promise<ReadState> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}`;
  const current = await call<{ membership: ReadState | null }>(page, "GET", path);
  expect(current.membership, "the person belongs to the conversation").not.toBeNull();
  const { lastReadSeq, unreadCount } = current.membership as ReadState;
  return { lastReadSeq, unreadCount };
}

/** The newest messages of the conversation as the server keeps them, the oldest first. */
export async function storedMessages(page: Page, conversation: Conversation): Promise<Message[]> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages?limit=100`;
  const list = await call<{ items: Message[] }>(page, "GET", path);
  return [...list.items].sort((left, right) => left.seq - right.seq);
}

/**
 * Writes a message or a reply through the API as the person of the page. If their rate limit is used up, for example by
 * a long history they have just filled, it waits as long as the server says (`Retry-After`).
 */
async function write(page: Page, path: string, body: string): Promise<Message> {
  // A repeated attempt carries the same ID: the server stores the message once.
  const data = { clientId: randomUUID(), body };
  for (;;) {
    const response = await page.request.post(path, { headers: { Origin: APP_ORIGIN, "X-Nacho-Csrf": "1" }, data });
    if (response.status() !== 429) {
      expect(response.ok(), `POST ${path} responds with ${response.status()}`).toBe(true);
      return (await response.json()) as Message;
    }
    const seconds = Number(response.headers()["retry-after"]);
    await new Promise((resolve) => setTimeout(resolve, (Number.isFinite(seconds) ? seconds : 1) * 1000));
  }
}

/** Sends messages through the API as the person of the page, one after the other; returns them in this order. */
export async function postMessages(page: Page, conversation: Conversation, bodies: string[]): Promise<Message[]> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages`;
  const messages: Message[] = [];
  for (const body of bodies) {
    messages.push(await write(page, path, body));
  }
  return messages;
}

/** Replies to a message through the API as the person of the page, one after the other; returns the replies in order. */
export async function postReplies(
  page: Page,
  conversation: Conversation,
  root: Message,
  bodies: string[],
): Promise<Message[]> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages/${root.id}/replies`;
  const replies: Message[] = [];
  for (const body of bodies) {
    replies.push(await write(page, path, body));
  }
  return replies;
}

/**
 * Fills a conversation through the API with this many numbered messages, or the thread of `root` with replies. The
 * people of the pages write at once, each one message after the other and as fast as the rate limit lets them. Who wrote
 * which message is open.
 */
export async function fillWith(
  authors: Page[],
  conversation: Conversation,
  count: number,
  root?: Message,
): Promise<void> {
  const messages = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages`;
  const path = root === undefined ? messages : `${messages}/${root.id}/replies`;
  let written = 0;
  const fill = async (author: Page) => {
    while (written < count) {
      written += 1;
      await write(author, path, `Nachricht ${written}`);
    }
  };
  await Promise.all(authors.map(fill));
}

/**
 * Lets others write until this message or reply stands at the upper edge of the list, still in view: less than its own
 * height above it. `post` writes one message and waits until the list shows it at its end.
 */
export async function postUntilAtEdge(message: Locator, scroller: Locator, post: () => Promise<void>): Promise<void> {
  const room = async () => {
    const [box, view] = [await message.boundingBox(), await scroller.boundingBox()];
    return box === null || view === null ? null : { above: box.y - view.y, height: box.height };
  };
  for (let now = await room(); now !== null && now.above >= now.height; now = await room()) {
    await post();
  }
  await expect(message).toBeInViewport();
}

/** Reads a thread up to this reply as the person of the page, as another device of theirs would. */
export async function readThread(
  page: Page,
  conversation: Conversation,
  root: Message,
  lastReadSeq: number,
): Promise<void> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages/${root.id}/thread/read-state`;
  await call(page, "PUT", path, { lastReadSeq });
}

/** Replies to a message through the API as the person of the page. */
export async function postReply(page: Page, conversation: Conversation, root: Message, body: string): Promise<Message> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages/${root.id}/replies`;
  return write(page, path, body);
}

/**
 * What the search of the space returns to the person of the page for a query: the texts of the hits, the newest first.
 */
export async function searchBodies(page: Page, spaceId: string, query: string): Promise<string[]> {
  const path = `/api/v1/spaces/${spaceId}/messages?limit=100&query=${encodeURIComponent(query)}`;
  const list = await call<{ items: { message: Message }[] }>(page, "GET", path);
  return list.items.map((item) => item.message.body);
}

/**
 * Waits until the person of the page can find at least so many messages for a query. The search engine learns of a
 * message a moment after it was sent (docs/specification.md 3.12, 5.11), and an open search asks only once.
 */
export async function untilFound(page: Page, spaceId: string, query: string, count: number): Promise<void> {
  const path = `/api/v1/spaces/${spaceId}/messages?limit=100&query=${encodeURIComponent(query)}`;
  await expect
    .poll(
      async () => {
        const list = await call<{ items: unknown[]; partsOfWords: boolean }>(page, "GET", path);
        // Until the engine is there, PostgreSQL answers and finds every message at once.
        return list.partsOfWords ? list.items.length : 0;
      },
      { message: `the search engine finds ${count} for "${query}"`, timeout: 40_000 },
    )
    .toBeGreaterThanOrEqual(count);
}

export interface Pair {
  anna: Person;
  ben: Person;
  space: SpaceSeed;
  bensPage: Page;
  main: Conversation;
}

/** Anna creates a space, Ben joins; afterwards both are in the main channel, which is still empty. */
export async function spaceWithTwo(page: Page, newSession: () => Promise<Page>): Promise<Pair> {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await openConversation(page, main.name);
  await expectConversation(bensPage, main.name);
  return { anna, ben, space, bensPage, main };
}

/** This many numbered texts, for example for a long history. */
export function numbered(count: number, prefix = "Nachricht"): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`);
}

/** The entry of a conversation in the sidebar, found by the name it is listed under there. */
export function conversationLink(page: Page, name: string): Locator {
  return page.locator(`[data-testid="conversation-link"][data-name=${JSON.stringify(name)}]`);
}

/** The name of a conversation in the sidebar: in bold while the conversation reports something unread. */
export function conversationName(page: Page, name: string): Locator {
  return conversationLink(page, name).getByTestId("conversation-link-name");
}

/** The history of the open conversation. */
export function history(page: Page): Locator {
  return page.getByTestId("message-history");
}

/**
 * Waits until the conversation is open: its name is in the header, the history is in place, and the real-time
 * connection is up, so that what others do from now on arrives.
 */
export async function expectConversation(page: Page, name: string): Promise<void> {
  await expect(page.getByTestId("conversation-name")).toHaveText(name);
  await expect(history(page)).toHaveAttribute("data-ready", "true");
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
}

/** Opens a conversation through the sidebar. */
export async function openConversation(page: Page, name: string): Promise<void> {
  await conversationLink(page, name).click();
  await expectConversation(page, name);
  await expect(conversationLink(page, name)).toHaveAttribute("aria-current", "page");
}

/** The confirmed message at this position of the conversation. */
export function messageAt(page: Page, seq: number): Locator {
  return page.locator(`[data-testid="message"][data-seq="${seq}"]`);
}

/** The row of the history that holds this element: a message with what stands above it (day, "New" divider). */
export function rowOf(page: Page, inner: Locator): Locator {
  return history(page).getByRole("listitem").filter({ has: inner });
}

/** The rendered text of the message at this position. */
export function bodyAt(page: Page, seq: number): Locator {
  return messageAt(page, seq).getByTestId("message-body");
}

/** The texts of all messages currently in the document, in their order. */
export function bodies(page: Page): Locator {
  return page.getByTestId("message").getByTestId("message-body");
}

/**
 * Types a text into the composer and sends it with Enter. Returns the message as soon as the server has confirmed it.
 * Assumes that the page shows the history up to its end and nobody else is sending right now.
 */
export async function sendMessage(page: Page, text: string): Promise<Locator> {
  const before = Number(await history(page).getAttribute("data-last-seq"));
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-input").press("Enter");
  await expectField(page.getByTestId("composer-input")).toHaveValue("");
  const message = messageAt(page, before + 1);
  await expect(message).toHaveAttribute("data-own", "true");
  await expect(page.getByTestId("outgoing-message")).toHaveCount(0);
  return message;
}

/**
 * Clicks a button that a message shows only while the pointer is on it. The rows move when the composer goes back to
 * one line shortly after focus has left it: a pointer they moved away from goes to the message again.
 */
export async function clickOnMessage(message: Locator, button: string): Promise<void> {
  await expect(async () => {
    await message.hover();
    await message.getByTestId(button).click({ timeout: 2_000 });
  }).toPass();
}

/** Opens the menu on a message. */
export async function openMessageMenu(page: Page, message: Locator): Promise<void> {
  await clickOnMessage(message, "message-menu");
  await expect(page.getByTestId("message-menu-content")).toBeVisible();
}

/**
 * Takes the focus away from the window or gives it back. Playwright treats every window as the one in front; the test
 * therefore changes the answer the page queries and tells the page about the change.
 */
export async function setFocused(page: Page, focused: boolean): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => value });
    window.dispatchEvent(new Event(value ? "focus" : "blur"));
  }, focused);
}

/** The unread counter on the entry of a space in the space rail. */
export function railUnread(railItem: Locator): Locator {
  return railItem.getByTestId("space-unread");
}

/** The row of a channel under "Browse channels", found by its name. */
export function channelRow(page: Page, name: string): Locator {
  return page.locator(`[data-testid="channel-row"][data-name=${JSON.stringify(name)}]`);
}

/** Creates a channel through the sidebar; afterwards the page is in it. */
export async function createChannelInDialog(
  page: Page,
  name: string,
  options: { private?: boolean; topic?: string; description?: string } = {},
): Promise<void> {
  await page.getByTestId("create-channel").click();
  await expect(page.getByTestId("create-channel-dialog")).toBeVisible();
  await page.getByTestId("channel-name-input").fill(name);
  if (options.private === true) {
    await page.getByTestId("channel-private").click();
  }
  if (options.topic !== undefined) {
    await page.getByTestId("channel-topic-input").fill(options.topic);
  }
  if (options.description !== undefined) {
    await page.getByTestId("channel-description-input").fill(options.description);
  }
  await page.getByTestId("create-channel-submit").click();
  await expectConversation(page, name);
  await expect(page.getByTestId("toast-channel-created")).toContainText(name);
  await expect(page.getByTestId("create-channel-dialog")).toBeHidden();
}

/** Opens the menu in the header of the open channel. */
export async function openChannelMenu(page: Page): Promise<void> {
  await page.getByTestId("conversation-menu").click();
  await expect(page.getByTestId("conversation-menu-content")).toBeVisible();
}

/** The tabs of a channel's dialog. */
export type ChannelTab = "info" | "members" | "settings" | "workflows" | "webhooks";

/** The dialog of a channel shows this tab. */
export async function expectChannelTab(page: Page, tab: ChannelTab): Promise<void> {
  await expect(page.getByTestId("channel-dialog")).toBeVisible();
  await expect(page.getByTestId(`channel-tab-${tab}`)).toHaveAttribute("aria-selected", "true");
}

/** Changes to a tab of the open dialog of a channel. */
export async function openChannelTab(page: Page, tab: ChannelTab): Promise<void> {
  await page.getByTestId(`channel-tab-${tab}`).click();
  await expectChannelTab(page, tab);
}

/**
 * Opens the dialog of the open channel through its menu: at its settings, or at its details for whoever may not change
 * anything.
 */
export async function openChannelSettings(page: Page): Promise<void> {
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-details").click();
  await expect(page.getByTestId("channel-dialog")).toBeVisible();
}

/** Opens the dialog of the open channel at its name, topic and description. */
export async function openChannelInfo(page: Page): Promise<void> {
  await openChannelSettings(page);
  await openChannelTab(page, "info");
}

/**
 * Saves the open dialog of a channel; afterwards it is closed. The confirmation of an earlier save may still be shown.
 */
export async function saveChannelSettings(page: Page): Promise<void> {
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("channel-dialog")).toBeHidden();
  await expect(page.getByTestId("toast-channel-saved").last()).toBeVisible();
}

/** Opens the dialog of the open channel at its members through the menu and waits for their list. */
export async function openChannelMembers(page: Page): Promise<void> {
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-members").click();
  await expectChannelTab(page, "members");
  await expect(page.getByTestId("channel-member-list")).toBeVisible();
}

/** The row of a person on the tab "Members" of a channel's dialog. */
export function channelMemberRow(page: Page, person: Pick<Person, "name">): Locator {
  return page.locator(`[data-testid="channel-member-row"][data-name=${JSON.stringify(person.name)}]`);
}

/** The checkbox of a person in a picker of members. */
export function memberOption(page: Page, person: Pick<Person, "name">): Locator {
  return page.locator(`[data-testid="member-option"][data-name=${JSON.stringify(person.name)}]`);
}
