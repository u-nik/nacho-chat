import { HISTORY_PAGE_SIZE, MESSAGE_GROUP_MS } from "../constants/chat.ts";
import type { components } from "./api/schema";
import type { OutgoingMessage } from "./outbox.ts";

type Message = components["schemas"]["Message"];

// Woher eine Seite des Verlaufs kommt: die Nachrichten vor oder nach einer Sequenznummer, ohne Angabe die jüngsten.
export interface HistoryParam {
  before?: number;
  after?: number;
}

interface HistoryPage {
  items: Message[];
}

// Der geladene Ausschnitt des Verlaufs: Seiten in aufsteigender Reihenfolge, lückenlos aneinander.
export interface History {
  pages: HistoryPage[];
  // Womit jede Seite geholt wurde; hier nur durchgereicht.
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

// Alle geladenen Nachrichten streng nach `seq`; überlappen sich Seiten nach einem Neuladen, zählt jede Nachricht einmal.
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

// Der Ausschnitt um eine Nachricht: Sie steht in der Mitte der Seite, davor und danach ist Zusammenhang.
export function aroundParam(seq: number, lastSeq: number): HistoryParam {
  const before = seq + Math.floor(HISTORY_PAGE_SIZE / 2) + 1;
  return before > lastSeq ? {} : { before };
}

interface ReadPosition {
  lastSeq: number;
  membership: { lastReadSeq: number; unreadCount: number } | null;
}

// Wo der Verlauf beginnt: an der verlinkten Nachricht, sonst an der ersten ungelesenen, sonst am Ende.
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

// Die Stelle, an der der Verlauf ohne Permalink öffnet: die erste ungelesene Nachricht, sonst das Ende.
export function openingSeq(conversation: ReadPosition): number {
  const membership = conversation.membership;
  return membership !== null && membership.unreadCount > 0 ? membership.lastReadSeq + 1 : conversation.lastSeq;
}

// Die Sequenz beginnt bei 1: Davor gibt es nichts zu laden.
export function olderParam(pages: readonly HistoryPage[]): HistoryParam | undefined {
  const bounds = historyBounds(pages);
  return bounds !== null && bounds.first > 1 ? { before: bounds.first } : undefined;
}

// Ob danach etwas kommt, steht in `lastSeq` der Konversation, nicht in der Seite; gefragt wird immer nach dem Ende des Geladenen.
export function newerParam(pages: readonly HistoryPage[]): HistoryParam {
  return { after: historyBounds(pages)?.last ?? 0 };
}

// Ob der Ausschnitt eine Sequenznummer enthält oder, bei leerem Verlauf, gar nichts fehlt.
export function coversSeq(history: History | undefined, seq: number): boolean {
  if (history === undefined) {
    return false;
  }
  const bounds = historyBounds(history.pages);
  return bounds === null ? seq === 0 : seq >= bounds.first && seq <= bounds.last;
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

// Der Name, unter dem ein Mitglied zuletzt im Ausschnitt geschrieben hat; null, wenn dort nichts von ihm steht.
export function authorName(messages: readonly Message[], memberId: string): string | null {
  return messages.findLast((message) => message.author.id === memberId)?.author.name ?? null;
}

function timeOf(iso: string | null): number {
  const time = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(time) ? 0 : time;
}

// Ob man selbst reagiert hat, sagt nur eine Antwort des Servers; ein Event geht an alle und lässt es offen. Was offen ist, gilt weiter wie bisher.
function keepOwnReactions(current: Message, next: Message): Message {
  if (next.reactions.every((reaction) => reaction.reacted !== undefined)) {
    return next;
  }
  const known = new Map(current.reactions.map((reaction) => [reaction.emoji, reaction.reacted]));
  return {
    ...next,
    reactions: next.reactions.map((reaction) =>
      reaction.reacted === undefined ? { ...reaction, reacted: known.get(reaction.emoji) ?? false } : reaction,
    ),
  };
}

// Antwort und Event derselben Änderung treffen in beliebiger Reihenfolge ein: Es gilt die höhere Fassung. Bei gleicher (ein Server vor M3 zählt sie nicht) bleibt gelöscht gelöscht, und die spätere Bearbeitung gilt.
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
  return keepOwnReactions(current, next);
}

export interface Placement {
  history: History | undefined;
  // Dem Ausschnitt fehlt etwas, das nur der Server nachliefern kann.
  reload: boolean;
}

function mapPages(history: History, change: (items: Message[], index: number) => Message[]): History {
  return { ...history, pages: history.pages.map((page, index) => ({ ...page, items: change(page.items, index) })) };
}

// Trägt eine Nachricht aus Antwort oder Event in den Ausschnitt ein. `knownLastSeq` ist, wie weit die Konversation vor dieser Nachricht reichte (null: unbekannt).
export function placeMessage(history: History | undefined, message: Message, knownLastSeq: number | null): Placement {
  if (history === undefined || history.pages.length === 0) {
    return { history, reload: false };
  }
  const bounds = historyBounds(history.pages);
  const lastPage = history.pages.length - 1;
  const append = () => mapPages(history, (items, index) => (index === lastPage ? [...items, message] : items));
  if (bounds === null) {
    // Der Verlauf war leer: Nur die erste Nachricht schließt an.
    return message.seq === 1 ? { history: append(), reload: false } : { history, reload: true };
  }
  if (history.pages.some((page) => page.items.some((entry) => entry.id === message.id))) {
    const replaced = mapPages(history, (items) =>
      items.map((entry) => (entry.id === message.id ? newerMessage(entry, message) : entry)),
    );
    return { history: replaced, reload: false };
  }
  if (message.seq === bounds.last + 1) {
    return { history: append(), reload: false };
  }
  if (message.seq < bounds.first) {
    return { history, reload: false };
  }
  if (message.seq <= bounds.last) {
    // Im Ausschnitt, aber unter anderer Kennung: Der Ausschnitt stimmt nicht mehr.
    return { history, reload: true };
  }
  // Dahinter mit Lücke. Endete der Ausschnitt schon vorher nicht am Ende der Konversation, lädt das Blättern nach; sonst fehlt etwas.
  const endedBefore = knownLastSeq !== null && bounds.last < knownLastSeq;
  return { history, reload: !endedBefore };
}

function dayOf(iso: string): number {
  const date = new Date(iso);
  return date.getFullYear() * 10_000 + (date.getMonth() + 1) * 100 + date.getDate();
}

interface RowBase {
  // Eigene Zeilen heißen nach ihrer Client-ID: Wird aus der ausstehenden Nachricht die bestätigte, bleibt es dieselbe Zeile.
  key: string;
  // Steht ohne eigenen Kopf unter der Nachricht davor.
  grouped: boolean;
  // Erste Zeile ihres Tages im Ausschnitt: Darüber steht das Datum.
  startsDay: boolean;
}

export interface MessageRow extends RowBase {
  kind: "message";
  message: Message;
  // Die erste ungelesene Nachricht: Darüber steht der Trenner „Neu“.
  startsUnread: boolean;
}

export interface OutgoingRow extends RowBase {
  kind: "outgoing";
  entry: OutgoingMessage;
}

export type HistoryRow = MessageRow | OutgoingRow;

interface RowOptions {
  // Der Lesestand, hinter dem der Trenner „Neu“ steht; null ohne Trenner.
  unreadAfterSeq: number | null;
  ownMemberId: string;
}

interface Previous {
  authorId: string;
  createdAt: string;
  deleted: boolean;
}

function follows(previous: Previous | null, authorId: string, createdAt: string): boolean {
  if (previous === null || previous.deleted || previous.authorId !== authorId) {
    return false;
  }
  const gap = timeOf(createdAt) - timeOf(previous.createdAt);
  return gap >= 0 && gap < MESSAGE_GROUP_MS;
}

function ownKey(clientId: string): string {
  return `own:${clientId}`;
}

// Die Zeilen des Verlaufs: jede Nachricht mit dem, was über ihr steht (Datum, Trenner „Neu“, Kopf), am Ende das noch nicht Gesendete.
export function historyRows(
  messages: readonly Message[],
  outgoing: readonly OutgoingMessage[],
  options: RowOptions,
): HistoryRow[] {
  const rows: HistoryRow[] = [];
  let previous: Previous | null = null;
  let day: number | null = null;
  for (const message of messages) {
    const messageDay = dayOf(message.createdAt);
    const startsDay = messageDay !== day;
    const startsUnread = options.unreadAfterSeq !== null && message.seq === options.unreadAfterSeq + 1;
    const deleted = message.deletedAt !== null;
    rows.push({
      kind: "message",
      key: message.author.id === options.ownMemberId ? ownKey(message.clientId) : message.id,
      message,
      startsDay,
      startsUnread,
      grouped: !startsDay && !startsUnread && !deleted && follows(previous, message.author.id, message.createdAt),
    });
    previous = { authorId: message.author.id, createdAt: message.createdAt, deleted };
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
    previous = { authorId: options.ownMemberId, createdAt: entry.createdAt, deleted: false };
    day = entryDay;
  }
  return rows;
}

export interface OpeningRow {
  index: number;
  align: "start" | "center";
}

// Wo der Verlauf beim Öffnen steht: an der verlinkten Nachricht, sonst am Trenner „Neu“; null heißt am Ende.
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
  // So viele Zeilen stehen jetzt vor der bisher ersten.
  count: number;
  // Die bisher erste Zeile, wenn sie dabei Datum oder Kopf verliert oder bekommt und deshalb ihre Höhe ändert; sonst null.
  resized: string | null;
}

// Was oben dazugekommen ist, seit `former` die erste Zeile war; null, wenn sie es noch ist oder es sie nicht mehr gibt.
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

// Die Nachrichten anderer, die seit `sinceSeq` am Ende dazugekommen sind: was Screenreadern anzusagen ist.
export function arrivedSince(messages: readonly Message[], sinceSeq: number, ownMemberId: string): Message[] {
  return messages.filter(
    (message) => message.seq > sinceSeq && message.author.id !== ownMemberId && message.deletedAt === null,
  );
}

// Eine Zeile für die Ansage: Leerraum zusammengezogen, nach `limit` Zeichen abgeschnitten.
export function summarize(body: string, limit: number): string {
  const line = [...body.replace(/\s+/gu, " ").trim()];
  return line.length > limit ? `${line.slice(0, limit).join("")}…` : line.join("");
}
