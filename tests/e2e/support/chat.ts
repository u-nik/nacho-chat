import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { addMember, createSpace, type SpaceSeed, signUp } from "./app.ts";
import { newPerson, type Person } from "./keycloak.ts";

const APP_ORIGIN = new URL(process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443").origin;

/** Eine Konversation, wie die API sie liefert, soweit die Tests sie brauchen. */
export interface Conversation {
  id: string;
  spaceId: string;
  name: string;
  etag: string;
  isMain: boolean;
}

/** Eine Nachricht, wie die API sie liefert, soweit die Tests sie brauchen. */
export interface Message {
  id: string;
  seq: number;
  body: string;
  permalink: string;
}

/** Der Lesestand der Person in einer Konversation, wie der Server ihn führt. */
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
 * Ein Aufruf an die API in der Session der Seite. Er trägt, was der Server von einem schreibenden Aufruf aus dem
 * Browser erwartet. Damit legen Tests an, was die Oberfläche (noch) nicht anlegt oder was zu tippen zu lange dauerte.
 */
async function call<T>(page: Page, method: string, path: string, data?: unknown, etag?: string): Promise<T> {
  const response = await page.request.fetch(path, {
    method,
    headers: { Origin: APP_ORIGIN, "X-Nacho-Csrf": "1", ...(etag === undefined ? {} : { "If-Match": etag }) },
    ...(data === undefined ? {} : { data }),
  });
  expect(response.ok(), `${method} ${path} antwortet mit ${response.status()}`).toBe(true);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

async function spaceEntry(page: Page, space: SpaceSeed): Promise<SpaceEntry> {
  const list = await call<{ items: SpaceEntry[] }>(page, "GET", "/api/v1/spaces?limit=100");
  const entry = list.items.find((candidate) => candidate.slug === space.slug);
  expect(entry, `${space.slug} steht in den Spaces der Person`).toBeDefined();
  return entry as SpaceEntry;
}

/** Die Mitglieds-ID der Person der Seite in diesem Space. */
export async function ownMemberId(page: Page, space: SpaceSeed): Promise<string> {
  return (await spaceEntry(page, space)).membership.memberId;
}

/** Der Haupt-Channel des Space, dem alle angehören. */
export async function mainChannel(page: Page, space: SpaceSeed): Promise<Conversation> {
  const { id } = await spaceEntry(page, space);
  const list = await call<{ items: Conversation[] }>(page, "GET", `/api/v1/spaces/${id}/conversations?limit=100`);
  const main = list.items.find((conversation) => conversation.isMain);
  expect(main, "der Space hat einen Haupt-Channel").toBeDefined();
  return { ...(main as Conversation), spaceId: id };
}

/** Legt als Person der Seite einen Channel an; sie gehört ihm danach an. */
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

/** Was sich an einem Channel ändern lässt, wie die API es annimmt. */
export interface ChannelChanges {
  topic?: string;
  private?: boolean;
  default?: boolean;
  archived?: boolean;
}

/** Ändert als Person der Seite einen Channel, auf dem Stand, den der Server gerade führt. */
export async function changeChannel(page: Page, channel: Conversation, changes: ChannelChanges): Promise<void> {
  const path = `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}`;
  const current = await call<Conversation>(page, "GET", path);
  await call(page, "PATCH", path, changes, current.etag);
}

/** Archiviert als Person der Seite einen Channel. */
export async function archiveChannel(page: Page, channel: Conversation): Promise<void> {
  await changeChannel(page, channel, { archived: true });
}

/** Öffnet als Person der Seite die Direktnachricht mit diesen Mitgliedern. */
export async function openDirect(page: Page, space: SpaceSeed, memberIds: string[]): Promise<Conversation> {
  const { id } = await spaceEntry(page, space);
  const direct = await call<Conversation>(page, "POST", `/api/v1/spaces/${id}/direct-conversations`, { memberIds });
  return { ...direct, spaceId: id };
}

/** Tritt als Person der Seite einem öffentlichen Channel bei. */
export async function joinChannel(page: Page, space: SpaceSeed, channel: Conversation): Promise<void> {
  const memberId = await ownMemberId(page, space);
  await call(page, "PUT", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/members/${memberId}`);
}

/** Fügt als Person der Seite ein anderes Mitglied des Space einem Channel hinzu. */
export async function addToChannel(page: Page, channel: Conversation, memberId: string): Promise<void> {
  await call(page, "PUT", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/members/${memberId}`);
}

/** Deaktiviert als Person der Seite ein Mitglied des Space oder holt es zurück, wie es ein Admin in einem anderen Tab täte. */
export async function setMemberStatus(
  page: Page,
  space: SpaceSeed,
  memberId: string,
  status: "active" | "deactivated",
): Promise<void> {
  const { id } = await spaceEntry(page, space);
  await call(page, "PATCH", `/api/v1/spaces/${id}/members/${memberId}`, { status });
}

/** Nimmt als Person der Seite ein Mitglied aus einem Channel. */
export async function removeFromChannel(page: Page, channel: Conversation, memberId: string): Promise<void> {
  await call(page, "DELETE", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/members/${memberId}`);
}

/** Stellt die Benachrichtigungen der Konversation für die Person der Seite um, wie es ein anderes Gerät täte. */
export async function setNotificationLevel(
  page: Page,
  conversation: Conversation,
  level: "all" | "mentions" | "muted",
): Promise<void> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/notification-level`;
  await call(page, "PUT", path, { level });
}

/** Löscht als Person der Seite einen Channel. */
export async function deleteChannel(page: Page, channel: Conversation): Promise<void> {
  await call(page, "DELETE", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}`);
}

/** Ändert als Person der Seite den Text einer ihrer Nachrichten. */
export async function editMessage(
  page: Page,
  conversation: Conversation,
  message: Message,
  body: string,
): Promise<void> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages/${message.id}`;
  await call(page, "PATCH", path, { body });
}

/** Ob es die Konversation für die Person der Seite gibt: Der Server antwortet sonst mit „nicht gefunden“. */
export async function conversationExists(page: Page, conversation: Conversation): Promise<boolean> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}`;
  const response = await page.request.get(path);
  expect([200, 404], `GET ${path} antwortet mit ${response.status()}`).toContain(response.status());
  return response.status() === 200;
}

/** Der Lesestand der Person der Seite in dieser Konversation, frisch vom Server. */
export async function readState(page: Page, conversation: Conversation): Promise<ReadState> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}`;
  const current = await call<{ membership: ReadState | null }>(page, "GET", path);
  expect(current.membership, "die Person gehört der Konversation an").not.toBeNull();
  const { lastReadSeq, unreadCount } = current.membership as ReadState;
  return { lastReadSeq, unreadCount };
}

/** Die jüngsten Nachrichten der Konversation, wie der Server sie führt, die älteste zuerst. */
export async function storedMessages(page: Page, conversation: Conversation): Promise<Message[]> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages?limit=100`;
  const list = await call<{ items: Message[] }>(page, "GET", path);
  return [...list.items].sort((left, right) => left.seq - right.seq);
}

/** Sendet als Person der Seite Nachrichten über die API, eine nach der anderen; liefert sie in dieser Reihenfolge. */
export async function postMessages(page: Page, conversation: Conversation, bodies: string[]): Promise<Message[]> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages`;
  const messages: Message[] = [];
  for (const body of bodies) {
    messages.push(await call<Message>(page, "POST", path, { clientId: randomUUID(), body }));
  }
  return messages;
}

/** Was die Suche des Space der Person der Seite zu einer Anfrage liefert: die Texte der Treffer, der jüngste zuerst. */
export async function searchBodies(page: Page, spaceId: string, query: string): Promise<string[]> {
  const path = `/api/v1/spaces/${spaceId}/messages?limit=100&query=${encodeURIComponent(query)}`;
  const list = await call<{ items: { message: Message }[] }>(page, "GET", path);
  return list.items.map((item) => item.message.body);
}

export interface Pair {
  anna: Person;
  ben: Person;
  space: SpaceSeed;
  bensPage: Page;
  main: Conversation;
}

/** Anna legt einen Space an, Ben tritt bei; beide stehen danach im Haupt-Channel, in dem noch nichts steht. */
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

/** So viele durchnummerierte Texte, etwa für einen langen Verlauf. */
export function numbered(count: number, prefix = "Nachricht"): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`);
}

/** Der Eintrag einer Konversation in der Seitenleiste, gefunden über den Namen, unter dem sie dort steht. */
export function conversationLink(page: Page, name: string): Locator {
  return page.locator(`[data-testid="conversation-link"][data-name=${JSON.stringify(name)}]`);
}

/** Der Verlauf der offenen Konversation. */
export function history(page: Page): Locator {
  return page.getByTestId("message-history");
}

/**
 * Wartet, bis die Konversation offen ist: Ihr Name steht im Kopf, der Verlauf an seiner Stelle, und die
 * Echtzeit-Verbindung steht, sodass ankommt, was andere ab jetzt tun.
 */
export async function expectConversation(page: Page, name: string): Promise<void> {
  await expect(page.getByTestId("conversation-name")).toHaveText(name);
  await expect(history(page)).toHaveAttribute("data-ready", "true");
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
}

/** Öffnet eine Konversation über die Seitenleiste. */
export async function openConversation(page: Page, name: string): Promise<void> {
  await conversationLink(page, name).click();
  await expectConversation(page, name);
  await expect(conversationLink(page, name)).toHaveAttribute("aria-current", "page");
}

/** Die bestätigte Nachricht an diesem Platz der Konversation. */
export function messageAt(page: Page, seq: number): Locator {
  return page.locator(`[data-testid="message"][data-seq="${seq}"]`);
}

/** Die Zeile des Verlaufs, in der dieses Element steht: eine Nachricht mit dem, was über ihr steht (Tag, Trenner „Neu“). */
export function rowOf(page: Page, inner: Locator): Locator {
  return history(page).getByRole("listitem").filter({ has: inner });
}

/** Der dargestellte Text der Nachricht an diesem Platz. */
export function bodyAt(page: Page, seq: number): Locator {
  return messageAt(page, seq).getByTestId("message-body");
}

/** Die Texte aller Nachrichten, die gerade im Dokument stehen, in ihrer Reihenfolge. */
export function bodies(page: Page): Locator {
  return page.getByTestId("message").getByTestId("message-body");
}

/**
 * Tippt einen Text ins Eingabefeld und sendet ihn mit Enter. Liefert die Nachricht, sobald der Server sie bestätigt
 * hat. Setzt voraus, dass die Seite den Verlauf bis zum Ende zeigt und gerade niemand sonst sendet.
 */
export async function sendMessage(page: Page, text: string): Promise<Locator> {
  const before = Number(await history(page).getAttribute("data-last-seq"));
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-input").press("Enter");
  await expect(page.getByTestId("composer-input")).toHaveValue("");
  const message = messageAt(page, before + 1);
  await expect(message).toHaveAttribute("data-own", "true");
  await expect(page.getByTestId("outgoing-message")).toHaveCount(0);
  return message;
}

/** Öffnet das Menü an einer Nachricht. */
export async function openMessageMenu(page: Page, message: Locator): Promise<void> {
  await message.hover();
  await message.getByTestId("message-menu").click();
  await expect(page.getByTestId("message-menu-content")).toBeVisible();
}

/** Der Zähler für Ungelesenes am Eintrag eines Space in der Space-Leiste. */
export function railUnread(railItem: Locator): Locator {
  return railItem.getByTestId("space-unread");
}

/** Die Zeile eines Channels unter „Channels durchstöbern“, gefunden über seinen Namen. */
export function channelRow(page: Page, name: string): Locator {
  return page.locator(`[data-testid="channel-row"][data-name=${JSON.stringify(name)}]`);
}

/** Legt über die Seitenleiste einen Channel an; danach steht die Seite in ihm. */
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

/** Öffnet das Menü in der Kopfzeile des offenen Channels. */
export async function openChannelMenu(page: Page): Promise<void> {
  await page.getByTestId("conversation-menu").click();
  await expect(page.getByTestId("conversation-menu-content")).toBeVisible();
}

/** Öffnet über das Menü des offenen Channels den Dialog mit seinen Angaben und Eigenschaften. */
export async function openChannelSettings(page: Page): Promise<void> {
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-details").click();
  await expect(page.getByTestId("channel-settings-dialog")).toBeVisible();
}

/** Speichert den offenen Dialog eines Channels; danach ist er zu. Die Bestätigung eines früheren Speicherns kann noch stehen. */
export async function saveChannelSettings(page: Page): Promise<void> {
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("channel-settings-dialog")).toBeHidden();
  await expect(page.getByTestId("toast-channel-saved").last()).toBeVisible();
}

/** Öffnet über das Menü des offenen Channels den Dialog „Mitglieder“ und wartet auf seine Liste. */
export async function openChannelMembers(page: Page): Promise<void> {
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-members").click();
  await expect(page.getByTestId("channel-members-dialog")).toBeVisible();
  await expect(page.getByTestId("channel-member-list")).toBeVisible();
}

/** Die Zeile einer Person im Dialog „Mitglieder“ eines Channels. */
export function channelMemberRow(page: Page, person: Pick<Person, "name">): Locator {
  return page.locator(`[data-testid="channel-member-row"][data-name=${JSON.stringify(person.name)}]`);
}

/** Das Kästchen einer Person in einer Auswahl aus Mitgliedern. */
export function memberOption(page: Page, person: Pick<Person, "name">): Locator {
  return page.locator(`[data-testid="member-option"][data-name=${JSON.stringify(person.name)}]`);
}
