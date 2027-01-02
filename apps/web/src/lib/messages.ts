import { HISTORY_PAGE_SIZE, HISTORY_PAGES_MAX, MESSAGE_GROUP_MS } from "../constants/chat.ts";
import { keepMarks } from "./acknowledgements.ts";
import type { components } from "./api/schema";
import { said } from "./forwarding.ts";
import { sameCustomStatus } from "./members.ts";
import type { OutgoingMessage } from "./outbox.ts";
import { canEditMessage, type Standing } from "./permissions.ts";
import { emojiKey } from "./reactions.ts";

type Message = components["schemas"]["Message"];

// Where a page of the history comes from: the messages before or after a sequence number, or the latest without either.
export interface HistoryParam {
  before?: number;
  after?: number;
}

export interface HistoryPage {
  items: Message[];
  // The server had no more before it: the page came back with room left. The first number says that no longer once
  // retention has removed messages (specification 3.35).
  start?: boolean;
}

// The loaded section of the history: pages in ascending order, adjacent without gaps.
export interface History {
  pages: HistoryPage[];
  // What each page was fetched with; only passed through here.
  pageParams: unknown[];
}

export interface HistoryBounds {
  first: number;
  last: number;
}

export function historyBounds(pages: readonly HistoryPage[]): HistoryBounds | null {
  let bounds: HistoryBounds | null = null;
  for (const page of pages) {
    for (const message of page.items) {
      bounds =
        bounds === null
          ? { first: message.seq, last: message.seq }
          : { first: Math.min(bounds.first, message.seq), last: Math.max(bounds.last, message.seq) };
    }
  }
  return bounds;
}

// Whether there is more before what is loaded. An empty page at the edge is the server's statement that nothing more
// comes there.
export function hasOlder(history: History): boolean {
  const [edge] = history.pages;
  const bounds = historyBounds(history.pages);
  return (
    bounds !== null &&
    bounds.first > 1 &&
    edge?.start !== true &&
    !(history.pages.length > 1 && edge?.items.length === 0)
  );
}

function isLatest(param: unknown): boolean {
  const { before, after } = (param ?? {}) as HistoryParam;
  return before === undefined && after === undefined;
}

// Whether what is loaded reaches the newest message of a conversation or thread that has given out the numbers up to
// `lastSeq`. An empty page at the edge takes precedence over what the caller knows. Where retention has removed the
// newest messages as well (up to `expiredSeq`), nothing carries the last number: there the page fetched from the end
// decides.
export function reachesEnd(history: History, lastSeq: number, expiredSeq = 0): boolean {
  const { pages, pageParams } = history;
  return (
    (historyBounds(pages)?.last ?? 0) >= lastSeq ||
    (pages.length > 1 && pages.at(-1)?.items.length === 0) ||
    (expiredSeq >= lastSeq && isLatest(pageParams.at(-1)))
  );
}

// All loaded messages strictly by `seq`; if pages overlap after a reload, each message counts once.
export function historyMessages(history: History | undefined): Message[] {
  if (history === undefined) {
    return [];
  }
  const bySeq = new Map<number, Message>();
  for (const page of history.pages) {
    for (const message of page.items) {
      bySeq.set(message.seq, message);
    }
  }
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

// The bound of the page that holds a message in its middle: half a page behind it.
export function aroundBefore(seq: number): number {
  return seq + Math.floor(HISTORY_PAGE_SIZE / 2) + 1;
}

// The section around a message: it sits in the middle of the page, with context before and after it.
export function aroundParam(seq: number, lastSeq: number): HistoryParam {
  const before = aroundBefore(seq);
  return before > lastSeq ? {} : { before };
}

interface ReadPosition {
  lastSeq: number;
  membership: { lastReadSeq: number; unreadCount: number } | null;
}

// Where the history starts: at the linked message, otherwise at the first unread one, otherwise at the end.
export function startParam(conversation: ReadPosition, anchorSeq: number | null): HistoryParam {
  if (anchorSeq !== null) {
    return aroundParam(anchorSeq, conversation.lastSeq);
  }
  const membership = conversation.membership;
  if (membership !== null && membership.unreadCount > 0) {
    return aroundParam(membership.lastReadSeq + 1, conversation.lastSeq);
  }
  return {};
}

// The point where the history opens without a permalink: the first unread message, otherwise the end.
export function openingSeq(conversation: ReadPosition): number {
  const membership = conversation.membership;
  return membership !== null && membership.unreadCount > 0 ? membership.lastReadSeq + 1 : conversation.lastSeq;
}

// The sequence starts at 1: there is nothing to load before it.
export function olderParam(pages: readonly HistoryPage[]): HistoryParam | undefined {
  const bounds = historyBounds(pages);
  return bounds !== null && bounds.first > 1 ? { before: bounds.first } : undefined;
}

// Whether more follows is in the conversation's `lastSeq`, not in the page; the request always starts at the end of
// what is loaded.
export function newerParam(pages: readonly HistoryPage[]): HistoryParam {
  return { after: historyBounds(pages)?.last ?? 0 };
}

// How a section pages, a conversation's history and a thread's replies alike: it holds at most `maxPages` pages, and a
// page loaded at one end drops the one at the other. Both cursors come from what is loaded and so still fit afterwards.
export const HISTORY_WINDOW = {
  maxPages: HISTORY_PAGES_MAX,
  getNextPageParam: (_lastPage: HistoryPage, pages: HistoryPage[]): HistoryParam => newerParam(pages),
  getPreviousPageParam: (_firstPage: HistoryPage, pages: HistoryPage[]): HistoryParam | undefined => olderParam(pages),
};

// What a section that reaches the end keeps while nobody shows it: its newest messages as one page, fetched like the
// end. The same section if it is no more than that.
export function latestPage(history: History): History {
  const messages = historyMessages(history);
  if (history.pages.length === 1 && messages.length <= HISTORY_PAGE_SIZE) {
    return history;
  }
  // With room left, the page is all there is.
  const start = messages.length <= HISTORY_PAGE_SIZE && history.pages[0]?.start === true;
  return { pages: [{ items: messages.slice(-HISTORY_PAGE_SIZE), ...(start ? { start } : {}) }], pageParams: [{}] };
}

// Whether the section contains a sequence number or, for an empty history, nothing is missing at all: up to `expiredSeq`,
// retention has removed everything.
export function coversSeq(history: History | undefined, seq: number, expiredSeq = 0): boolean {
  if (history === undefined) {
    return false;
  }
  const bounds = historyBounds(history.pages);
  return bounds === null ? seq <= expiredSeq : seq >= bounds.first && seq <= bounds.last;
}

export function findMessage(history: History | undefined, messageId: string): Message | null {
  for (const page of history?.pages ?? []) {
    const message = page.items.find((entry) => entry.id === messageId);
    if (message !== undefined) {
      return message;
    }
  }
  return null;
}

// Name and picture under which a member last wrote in the section; null if nothing from them is there.
export function lastAuthor(messages: readonly Message[], memberId: string): Message["author"] | null {
  return messages.findLast((message) => message.author.id === memberId)?.author ?? null;
}

// Whether the person can edit the message as long as its channel is not archived: not a deleted one, and not the entry of
// a call, which the server writes (3.29).
export function isEditable(space: Standing, message: Message): boolean {
  return (
    message.deletedAt === null &&
    message.kind !== "call" &&
    message.selfDeleting == null &&
    canEditMessage(space, message.author.id)
  );
}

// The message as the conversation's history holds it: a reply that was also sent there (`conversationPlace`) has a place of
// its own in it. null: a reply that is only in its thread.
export function historyEntry(message: Message): Message | null {
  if (message.threadRootId === null) {
    return message;
  }
  const place = message.conversationPlace;
  return place == null ? null : { ...message, seq: place.seq };
}

// The reply as its thread holds it, wherever it was read.
export function threadEntry(message: Message): Message {
  const place = message.conversationPlace;
  return place == null ? message : { ...message, seq: place.threadSeq };
}

function timeOf(iso: string | null): number {
  const time = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(time) ? 0 : time;
}

// Only a response from the server says whether the person reacted themselves; an event goes to everyone and leaves this
// open. Whatever is open keeps its previous value, whichever spelling of the emoji the message carries by now: an entry
// that is the only one of its emoji takes it from every spelling the message carried before. Where a server of the
// previous release lists two spellings side by side, each keeps its own.
function keepOwnReactions(current: Message, next: Message): Message {
  if (next.reactions.every((reaction) => reaction.reacted !== undefined)) {
    return next;
  }
  const spelled = new Map(current.reactions.map((reaction) => [reaction.emoji, reaction.reacted]));
  const keys = next.reactions.map((reaction) => emojiKey(reaction.emoji));
  return {
    ...next,
    reactions: next.reactions.map((reaction) => {
      if (reaction.reacted !== undefined) {
        return reaction;
      }
      const key = emojiKey(reaction.emoji);
      const alone = keys.filter((other) => other === key).length === 1;
      const reacted = alone
        ? current.reactions.some((entry) => emojiKey(entry.emoji) === key && entry.reacted === true)
        : (spelled.get(reaction.emoji) ?? false);
      return { ...reaction, reacted };
    }),
  };
}

type RepliedMessage = components["schemas"]["RepliedMessage"];

// The message a thread hangs on changes without its replies: of two copies the higher revision wins, and the thread
// only grows.
function newerReplied(current: RepliedMessage, next: RepliedMessage): RepliedMessage {
  const newer = next.revision < current.revision ? current : next;
  const lastReplySeq = Math.max(current.lastReplySeq, next.lastReplySeq);
  return newer.lastReplySeq === lastReplySeq ? newer : { ...newer, lastReplySeq };
}

// A reply keeps its place in the conversation for good: a copy without it comes from a pod of the previous release.
function keepPlace(current: Message, next: Message): Message {
  const place = current.conversationPlace;
  if (place == null) {
    return next;
  }
  const root = next.conversationPlace == null ? place.root : newerReplied(place.root, next.conversationPlace.root);
  return { ...next, seq: current.seq, conversationPlace: { ...place, root } };
}

// Only a response from the server says where the original of a forwarded message stands; an event goes to everyone and
// leaves this open. What the person was told keeps counting until the original is gone.
function keepOrigin(current: Message, next: Message): Message {
  const origin = current.forwarded?.origin;
  if (next.forwarded == null || next.forwarded.origin !== undefined || origin === undefined) {
    return next;
  }
  return { ...next, forwarded: { ...next.forwarded, origin: next.forwarded.originalDeleted ? null : origin } };
}

// The status of the author (docs/specification.md 3.13) is no part of the message: whatever changes it says so with
// `member.updated`, and an event leaves out that of an author who has left the conversation. What is shown stays.
function keepStatus(current: Message, next: Message): Message {
  const known = current.author.customStatus;
  if (sameCustomStatus(known, next.author.customStatus)) {
    return next;
  }
  const { customStatus: _, ...author } = next.author;
  return { ...next, author: known === undefined ? author : { ...author, customStatus: known } };
}

// The response and the event for the same change arrive in any order: the higher revision wins. With equal revisions (a
// server before M3 does not count them), deleted stays deleted, and the later edit wins.
export function newerMessage(current: Message, next: Message): Message {
  if (next.revision < current.revision) {
    return current;
  }
  if (next.revision === current.revision) {
    if (current.deletedAt !== null && next.deletedAt === null) {
      return current;
    }
    if (next.deletedAt === null && timeOf(current.editedAt) > timeOf(next.editedAt)) {
      return current;
    }
  }
  return keepStatus(
    current,
    keepPlace(current, keepOrigin(current, keepMarks(current, keepOwnReactions(current, next)))),
  );
}

// The message without one of its files, as the server shows it after the removal. The same object if the file is no
// longer on it: the event was faster than the response.
export function withoutFile(message: Message, fileId: string): Message {
  if (!message.attachments.some((file) => file.id === fileId)) {
    return message;
  }
  return { ...message, attachments: message.attachments.filter((file) => file.id !== fileId) };
}

// Whether the file is all the message holds: the server keeps it then (`message_would_be_empty`), and what is left is
// deleting the message.
export function isLastContent(message: Message, fileId: string): boolean {
  return message.body === "" && message.attachments.every((file) => file.id === fileId);
}

export interface Placement {
  history: History | undefined;
  // The section is missing something only the server can supply.
  reload: boolean;
}

function mapPages(history: History, change: (items: Message[], index: number) => Message[]): History {
  return { ...history, pages: history.pages.map((page, index) => ({ ...page, items: change(page.items, index) })) };
}

// The history after a message in it or before it has changed that replies there hang on: they name it.
export function withRepliedMessage(history: History | undefined, root: Message): History | undefined {
  const names = (message: Message) => message.conversationPlace?.root.id === root.id;
  if (history === undefined || !history.pages.some((page) => page.items.some(names))) {
    return history;
  }
  const shown = said(root);
  return mapPages(history, (items) =>
    items.map((message) => {
      const place = message.conversationPlace;
      if (place == null || !names(message)) {
        return message;
      }
      const next = {
        id: root.id,
        kind: shown.kind,
        body: shown.body,
        mentions: shown.mentions,
        groupMentions: shown.groupMentions,
        customEmoji: shown.customEmoji ?? [],
        attachmentCount: shown.attachments.length,
        ...(root.call?.startedWith === undefined ? {} : { callStartedWith: root.call.startedWith }),
        deletedAt: root.deletedAt,
        revision: root.revision,
        lastReplySeq: root.thread?.lastReplySeq ?? 0,
      };
      return { ...message, conversationPlace: { ...place, root: newerReplied(place.root, next) } };
    }),
  );
}

// Enters a message from a response or an event into the section. `knownLastSeq` is how far the conversation reached
// before this message (null: unknown), `expiredSeq` up to where retention has emptied it.
export function placeMessage(
  history: History | undefined,
  message: Message,
  knownLastSeq: number | null,
  expiredSeq = 0,
): Placement {
  if (history === undefined || history.pages.length === 0) {
    return { history, reload: false };
  }
  const bounds = historyBounds(history.pages);
  const lastPage = history.pages.length - 1;
  const append = () => mapPages(history, (items, index) => (index === lastPage ? [...items, message] : items));
  const reached = knownLastSeq !== null && reachesEnd(history, knownLastSeq, expiredSeq);
  // The message right after the newest one connects even where the section holds nothing with that number any more.
  const next = reached && message.seq === knownLastSeq + 1;
  if (bounds === null) {
    // The history was empty: only the first message connects to it.
    return message.seq === 1 || next ? { history: append(), reload: false } : { history, reload: true };
  }
  if (history.pages.some((page) => page.items.some((entry) => entry.id === message.id))) {
    const replaced = mapPages(history, (items) =>
      items.map((entry) => (entry.id === message.id ? newerMessage(entry, message) : entry)),
    );
    return { history: replaced, reload: false };
  }
  if (message.seq === bounds.last + 1 || next) {
    return { history: append(), reload: false };
  }
  if (message.seq < bounds.first) {
    return { history, reload: false };
  }
  if (message.seq <= bounds.last) {
    // Within the section, but under a different ID: the section is no longer accurate.
    return { history, reload: true };
  }
  // After it, with a gap. If the section already did not end at the end of the conversation, paging loads the rest;
  // otherwise something is missing.
  return { history, reload: knownLastSeq === null || reached };
}

function dayOf(iso: string): number {
  const date = new Date(iso);
  return date.getFullYear() * 10_000 + (date.getMonth() + 1) * 100 + date.getDate();
}

interface RowBase {
  // Own rows are keyed by their client ID: when the pending message becomes the confirmed one, it stays the same row.
  key: string;
  // Sits under the previous message without a header of its own.
  grouped: boolean;
  // First row of its day in the section: the date sits above it.
  startsDay: boolean;
}

export interface MessageRow extends RowBase {
  kind: "message";
  message: Message;
  // The first unread message: the "New" divider sits above it.
  startsUnread: boolean;
}

export interface OutgoingRow extends RowBase {
  kind: "outgoing";
  entry: OutgoingMessage;
}

export type HistoryRow = MessageRow | OutgoingRow;

interface RowOptions {
  // The read state after which the "New" divider sits; null without a divider.
  unreadAfterSeq: number | null;
  ownMemberId: string;
  // The rows are the replies of a thread.
  inThread?: boolean;
}

interface Previous {
  authorId: string;
  createdAt: string;
  deleted: boolean;
  label: string;
}

// What a message carries next to its author's name, as one value: the label of one posted through a webhook (3.23) and
// the application that wrote it for the person (3.30). A message with another one gets a header of its own, so that it
// shows. Without either, and from a pod of the previous release, empty.
function labelOf(message: Pick<Message, "label" | "via">): string {
  const { label, via } = message;
  return label == null && via == null ? "" : `${label?.emoji ?? ""}\u0000${label?.name ?? ""}\u0000${via ?? ""}`;
}

// A reply stands apart in the history: what it answers sits above it, and the next message is none of its thread's.
function groupLabel(message: Message, inThread: boolean): string {
  return !inThread && message.threadRootId !== null ? message.id : labelOf(message);
}

function follows(previous: Previous | null, authorId: string, createdAt: string, label = ""): boolean {
  if (previous === null || previous.deleted || previous.authorId !== authorId || previous.label !== label) {
    return false;
  }
  const gap = timeOf(createdAt) - timeOf(previous.createdAt);
  return gap >= 0 && gap < MESSAGE_GROUP_MS;
}

function ownKey(clientId: string): string {
  return `own:${clientId}`;
}

// Whether a message is the first one after `after`. The number right behind it may be missing (specification 3.35), and
// what is loaded may begin later: then its first message says nothing.
function isFirstAfter(after: number | null, previousSeq: number | null, seq: number): boolean {
  if (after === null || seq <= after) {
    return false;
  }
  return previousSeq === null ? seq === after + 1 : previousSeq <= after;
}

// The rows of the history: each message with what sits above it (date, "New" divider, header), and at the end what has
// not been sent yet.
export function historyRows(
  messages: readonly Message[],
  outgoing: readonly OutgoingMessage[],
  options: RowOptions,
): HistoryRow[] {
  const rows: HistoryRow[] = [];
  let previous: Previous | null = null;
  let previousSeq: number | null = null;
  let day: number | null = null;
  for (const message of messages) {
    const label = groupLabel(message, options.inThread === true);
    const messageDay = dayOf(message.createdAt);
    const startsDay = messageDay !== day;
    const startsUnread = isFirstAfter(options.unreadAfterSeq, previousSeq, message.seq);
    const deleted = message.deletedAt !== null;
    rows.push({
      kind: "message",
      key: message.author.id === options.ownMemberId ? ownKey(message.clientId) : message.id,
      message,
      startsDay,
      startsUnread,
      grouped:
        !startsDay && !startsUnread && !deleted && follows(previous, message.author.id, message.createdAt, label),
    });
    previous = { authorId: message.author.id, createdAt: message.createdAt, deleted, label };
    previousSeq = message.seq;
    day = messageDay;
  }
  for (const entry of outgoing) {
    const entryDay = dayOf(entry.createdAt);
    const startsDay = entryDay !== day;
    rows.push({
      kind: "outgoing",
      key: ownKey(entry.clientId),
      entry,
      startsDay,
      grouped: !startsDay && follows(previous, options.ownMemberId, entry.createdAt),
    });
    previous = { authorId: options.ownMemberId, createdAt: entry.createdAt, deleted: false, label: "" };
    day = entryDay;
  }
  return rows;
}

// The message arrow up in the empty composer opens (specification 3.7): the one whose edit is open already (`openId`),
// which keeps what was typed there, otherwise the person's latest that they can edit. null: there is none; the message
// of the open edit is not loaded, and what was typed there would be lost; or a newer one is still on its way, and the
// key would open the one before it.
export function messageToEdit(rows: readonly HistoryRow[], space: Standing, openId: string | null): Message | null {
  const loaded = rows.flatMap((row) => (row.kind === "message" ? [row.message] : []));
  const open = openId === null ? null : loaded.find((message) => message.id === openId);
  if (open === undefined) {
    return null;
  }
  // Deleted in the meantime, it can no longer be edited, and its field is gone.
  if (open !== null && isEditable(space, open)) {
    return open;
  }
  return rows.some((row) => row.kind === "outgoing" && row.entry.status === "sending")
    ? null
    : (loaded.findLast((message) => isEditable(space, message)) ?? null);
}

export interface OpeningRow {
  index: number;
  align: "start" | "center";
}

// Where the history opens: at the linked message, otherwise at the "New" divider; null means at the end.
export function openingRow(rows: readonly HistoryRow[], anchorId: string | null): OpeningRow | null {
  const anchor =
    anchorId === null ? -1 : rows.findIndex((row) => row.kind === "message" && row.message.id === anchorId);
  if (anchor >= 0) {
    return { index: anchor, align: "center" };
  }
  const unread = rows.findIndex((row) => row.kind === "message" && row.startsUnread);
  return unread >= 0 ? { index: unread, align: "start" } : null;
}

export interface Prepend {
  // This many rows now sit before the former first one.
  count: number;
  // The former first row if it gains or loses a date or header and so changes its height; otherwise null.
  resized: string | null;
}

// What was added at the top since `former` was the first row; null if it still is or no longer exists.
export function prependOf(former: HistoryRow | null, rows: readonly HistoryRow[]): Prepend | null {
  if (former === null) {
    return null;
  }
  const index = rows.findIndex((row) => row.key === former.key);
  const now = rows[index];
  if (index <= 0 || now === undefined) {
    return null;
  }
  const resized = now.grouped !== former.grouped || now.startsDay !== former.startsDay;
  return { count: index, resized: resized ? former.key : null };
}

// The row that is first now because the rows before it were dropped, if that gives it a date or header and so changes
// its height; otherwise null.
export function resizedByTrim(former: readonly HistoryRow[], rows: readonly HistoryRow[]): string | null {
  const first = rows[0];
  if (first === undefined) {
    return null;
  }
  const index = former.findIndex((row) => row.key === first.key);
  const before = former[index];
  if (index <= 0 || before === undefined) {
    return null;
  }
  return before.grouped !== first.grouped || before.startsDay !== first.startsDay ? first.key : null;
}

// Other people's messages added at the end since `sinceSeq`: what to announce to screen readers.
export function arrivedSince(messages: readonly Message[], sinceSeq: number, ownMemberId: string): Message[] {
  return messages.filter(
    (message) => message.seq > sinceSeq && message.author.id !== ownMemberId && message.deletedAt === null,
  );
}

// One line for the announcement: whitespace collapsed, cut off after `limit` characters.
export function summarize(body: string, limit: number): string {
  const line = [...body.replace(/\s+/gu, " ").trim()];
  return line.length > limit ? `${line.slice(0, limit).join("")}…` : line.join("");
}
