import { UNREAD_BADGE_MAX } from "../constants/chat.ts";
import type { components } from "./api/schema";

type Conversation = components["schemas"]["Conversation"];
type ConversationList = components["schemas"]["ConversationList"];
type MemberRef = components["schemas"]["MemberRef"];
type NotificationLevel = components["schemas"]["NotificationLevel"];
type UnreadCounts = components["schemas"]["UnreadCounts"];

export function isChannel(conversation: Pick<Conversation, "kind">): boolean {
  return conversation.kind === "public" || conversation.kind === "private";
}

// Eine Direktnachricht heißt nach den anderen; wer allein übrig ist, sieht die ganze Runde.
export function otherParticipants(
  conversation: Pick<Conversation, "participants">,
  ownMemberId: string,
): readonly MemberRef[] {
  const others = conversation.participants.filter((participant) => participant.id !== ownMemberId);
  return others.length > 0 ? others : conversation.participants;
}

export function listNames(names: readonly string[], locale: string): string {
  return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names);
}

// Der Name, unter dem eine Konversation erscheint: der des Channels, bei Direktnachrichten die anderen Teilnehmer. `deletedAccount` steht für jemanden, dessen Account gelöscht ist.
export function conversationName(
  conversation: Pick<Conversation, "kind" | "name" | "participants">,
  ownMemberId: string,
  locale: string,
  deletedAccount: string,
): string {
  if (isChannel(conversation)) {
    return conversation.name;
  }
  const names = otherParticipants(conversation, ownMemberId).map((participant) =>
    participant.name === "" ? deletedAccount : participant.name,
  );
  return listNames(names, locale);
}

// Wer von den anderen im Space nicht mehr aktiv ist: Eine Nachricht dorthin erreicht die Person nicht.
export function inactiveParticipants(
  conversation: Pick<Conversation, "participants">,
  ownMemberId: string,
): readonly MemberRef[] {
  return otherParticipants(conversation, ownMemberId).filter((participant) => participant.status !== "active");
}

// Die Konversation, zu der ein Tastenkürzel von der gezeigten aus wechselt: die nächste (`step` 1) oder vorige (-1) in der Reihenfolge der Seitenleiste, am Ende wieder von vorn; mit `unreadOnly` nur unter denen mit Ungelesenem. Ohne gezeigte Konversation ist es die erste oder letzte. null: Es gibt kein anderes Ziel.
export function neighbourConversation(
  ordered: readonly Conversation[],
  currentId: string | null,
  step: 1 | -1,
  unreadOnly: boolean,
): Conversation | null {
  const count = ordered.length;
  const current = ordered.findIndex((conversation) => conversation.id === currentId);
  const start = current >= 0 ? current : step === 1 ? -1 : count;
  for (let moved = 1; moved <= count; moved += 1) {
    const candidate = ordered[(((start + step * moved) % count) + count) % count];
    if (candidate === undefined || candidate.id === currentId) {
      continue;
    }
    if (!unreadOnly || reportedCount(candidate) > 0) {
      return candidate;
    }
  }
  return null;
}

// Das Gegenüber einer Direktnachricht zu zweit, solange es dem Space aktiv angehört: Von ihm zeigt sie den Status. Im Gespräch mit sich selbst ist man es selbst.
export function directPeer(
  conversation: Pick<Conversation, "kind" | "participants">,
  ownMemberId: string,
): MemberRef | undefined {
  if (conversation.kind !== "dm") {
    return undefined;
  }
  const [peer] = otherParticipants(conversation, ownMemberId);
  return peer?.status === "active" ? peer : undefined;
}

export interface ConversationSections {
  channels: Conversation[];
  directs: Conversation[];
}

// Die Seitenleiste: Channels und Direktnachrichten je nach Namen in der Reihenfolge der Sprache; bei Gleichstand entscheidet die Kennung, damit nichts springt.
export function conversationSections(
  items: readonly Conversation[],
  nameOf: (conversation: Conversation) => string,
  locale: string,
): ConversationSections {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const byName = (left: Conversation, right: Conversation) =>
    collator.compare(nameOf(left), nameOf(right)) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  return {
    channels: items.filter((conversation) => isChannel(conversation)).sort(byName),
    directs: items.filter((conversation) => !isChannel(conversation)).sort(byName),
  };
}

// Wohin ein Space zuerst führt: in die zuletzt geöffnete Konversation, solange man ihr angehört, sonst in den Haupt-Channel.
export function startConversation(
  items: readonly Conversation[],
  lastConversationId: string | null,
): Conversation | null {
  return (
    items.find((conversation) => conversation.id === lastConversationId) ??
    items.find((conversation) => conversation.isMain) ??
    null
  );
}

// Stumm ist eine Konversation für das Mitglied, das sie so gestellt hat: Sie meldet sich nicht und zählt nicht zum Ungelesenen des Space.
export function isMuted(conversation: Pick<Conversation, "membership">): boolean {
  return conversation.membership?.notificationLevel === "muted";
}

// Das Ungelesene, das eine Konversation meldet: keines, wenn sie stumm ist. Was sich in ihr angesammelt hat, steht in ihr selbst; ihre Erwähnungen zählen eigens weiter.
export function reportedUnread(conversation: Pick<Conversation, "membership">): number {
  return isMuted(conversation) ? 0 : (conversation.membership?.unreadCount ?? 0);
}

// Wie viel eine Konversation meldet, wo nur eine Zahl Platz hat (Schnellwechsler, Kürzel zum nächsten Ungelesenen): ihr Ungelesenes und, wenn sie stumm ist, nur das, worin die Person erwähnt ist.
export function reportedCount(conversation: Pick<Conversation, "membership">): number {
  return isMuted(conversation) ? (conversation.membership?.mentionCount ?? 0) : reportedUnread(conversation);
}

// Was im Space ungelesen ist. Eine stumme Konversation zählt nicht mit, so wenig wie beim Server; ihr eigener Zähler bleibt.
export function unreadTotal(items: readonly Conversation[]): number {
  return items.reduce((sum, conversation) => sum + reportedUnread(conversation), 0);
}

export function mutedTotal(items: readonly Conversation[]): number {
  return items.filter(isMuted).length;
}

// In wie vielen ungelesenen Nachrichten der eigenen Konversationen die Person erwähnt ist.
export function mentionTotal(items: readonly Conversation[]): number {
  return items.reduce((sum, conversation) => sum + (conversation.membership?.mentionCount ?? 0), 0);
}

export function unreadBadge(count: number): string {
  return count > UNREAD_BADGE_MAX ? `${UNREAD_BADGE_MAX}+` : String(count);
}

export interface Waiting {
  kind: "unread" | "threads" | "mentions";
  count: number;
}

// Was in einem Space wartet, in der Reihenfolge, in der sein Label es nennt. Der Zähler daneben zeigt eine Summe; das Label sagt, woraus sie besteht: Ein Thread mit neuen Antworten ist keine ungelesene Nachricht. Genannt wird nur, wovon es etwas gibt.
export function waitingIn(unread: number, threads: number, mentions: number): Waiting[] {
  const all: Waiting[] = [
    { kind: "unread", count: unread },
    { kind: "threads", count: threads },
    { kind: "mentions", count: mentions },
  ];
  return all.filter((entry) => entry.count > 0);
}

// Ungelesen ist, was nach dem Lesestand kommt: Der Zähler wird immer aus beiden Sequenznummern gerechnet, nie fortgeschrieben. In welchen dieser Nachrichten die Person erwähnt ist, weiß nur der Server; der Client zählt neue mit und weiß, dass ohne Ungelesenes auch keine Erwähnung offen ist.
function positioned(
  conversation: Conversation,
  lastSeq: number,
  lastReadSeq: number,
  mentionCount: number = conversation.membership?.mentionCount ?? 0,
): Conversation {
  if (conversation.membership === null) {
    return { ...conversation, lastSeq };
  }
  const unreadCount = Math.max(lastSeq - lastReadSeq, 0);
  return {
    ...conversation,
    lastSeq,
    membership: {
      ...conversation.membership,
      lastReadSeq,
      unreadCount,
      mentionCount: unreadCount === 0 ? 0 : mentionCount,
    },
  };
}

function changed(
  list: ConversationList | undefined,
  conversationId: string,
  change: (conversation: Conversation) => Conversation,
): ConversationList | undefined {
  if (list === undefined || !list.items.some((entry) => entry.id === conversationId)) {
    return list;
  }
  return { ...list, items: list.items.map((entry) => (entry.id === conversationId ? change(entry) : entry)) };
}

// Eine Nachricht mit dieser Sequenznummer gibt es: Die Konversation reicht mindestens bis dorthin. Wer sie selbst schrieb, hat bis dahin gelesen. `mentioned`: Sie erwähnt die Person; gezählt wird das einmal, wenn die Nachricht für die Liste neu ist.
export function withMessageSeq(
  list: ConversationList | undefined,
  conversationId: string,
  seq: number,
  own: boolean,
  mentioned = false,
): ConversationList | undefined {
  return changed(list, conversationId, (conversation) => {
    const fresh = seq > conversation.lastSeq;
    const lastSeq = Math.max(conversation.lastSeq, seq);
    const read = conversation.membership?.lastReadSeq ?? 0;
    const mentions = (conversation.membership?.mentionCount ?? 0) + (fresh && mentioned && !own ? 1 : 0);
    return positioned(conversation, lastSeq, own ? Math.max(read, seq) : read, mentions);
  });
}

export type MessageCount =
  // Die Liste führt die Konversation: Sie trägt die Nachricht, und der Zähler des Space ist ihre Summe.
  | { kind: "listed"; list: ConversationList }
  // Der Liste fehlt die Konversation, obwohl nur deren Mitglieder die Nachricht hören: Die Liste ist veraltet und lädt neu.
  | { kind: "missing" }
  // Keine Liste, die zählt: Die Zähler des Space zählen selbst um so viel weiter.
  | { kind: "unlisted"; unread: number; mentions: number }
  // Keine Liste, und im Space gibt es stumme Konversationen: Ob die Nachricht zählt, weiß nur der Server.
  | { kind: "uncertain" };

// Wie eine neue Nachricht in die Zähler eines Space eingeht. `list` ist seine Liste nur, solange sie jemand zeigt; eine, die bloß im Cache liegt, lädt niemand nach, und ihr kann die Konversation fehlen. `mutedInSpace`: wie viele Konversationen des Space die Person stumm geschaltet hat.
export function countMessage(
  list: ConversationList | undefined,
  conversationId: string,
  seq: number,
  own: boolean,
  mentioned = false,
  mutedInSpace = 0,
): MessageCount {
  if (list === undefined) {
    if (!own && mutedInSpace > 0) {
      return { kind: "uncertain" };
    }
    return { kind: "unlisted", unread: own ? 0 : 1, mentions: !own && mentioned ? 1 : 0 };
  }
  if (!list.items.some((entry) => entry.id === conversationId)) {
    return { kind: "missing" };
  }
  return { kind: "listed", list: withMessageSeq(list, conversationId, seq, own, mentioned) ?? list };
}

// Der Lesestand darf auch zurückgehen: So wird eine Konversation wieder ungelesen. `mentionCount` nennt der Server mit dem Stand; ohne Angabe (ein Server vor M3) bleibt der bisherige Wert.
export function withReadState(
  list: ConversationList | undefined,
  conversationId: string,
  lastReadSeq: number,
  mentionCount?: number,
): ConversationList | undefined {
  return changed(list, conversationId, (conversation) =>
    positioned(conversation, conversation.lastSeq, lastReadSeq, mentionCount),
  );
}

// Die Stufe, die das Mitglied für eine Konversation gewählt hat, aus der Antwort auf die eigene Wahl.
export function withNotificationLevel(
  list: ConversationList | undefined,
  conversationId: string,
  level: NotificationLevel,
): ConversationList | undefined {
  return changed(list, conversationId, (conversation) => levelled(conversation, level));
}

export function levelled(conversation: Conversation, level: NotificationLevel): Conversation {
  if (conversation.membership === null || conversation.membership.notificationLevel === level) {
    return conversation;
  }
  return { ...conversation, membership: { ...conversation.membership, notificationLevel: level } };
}

// Der neu geladene Stand einer Konversation. Was die Liste inzwischen aus Events weiß, bleibt: eine jüngere Nachricht und der Lesestand, den das eigene Senden gesetzt hat.
export function mergeConversation(current: Conversation | undefined, next: Conversation): Conversation {
  if (current === undefined || next.membership === null) {
    return next;
  }
  const lastSeq = Math.max(current.lastSeq, next.lastSeq);
  const known = current.membership?.lastReadSeq ?? 0;
  return positioned(next, lastSeq, known > next.lastSeq ? known : next.membership.lastReadSeq);
}

// Trägt eine Konversation in die eigene Liste ein; eine, der man nicht angehört, steht dort nicht.
export function withConversation(
  list: ConversationList | undefined,
  conversation: Conversation,
): ConversationList | undefined {
  if (list === undefined) {
    return undefined;
  }
  if (conversation.membership === null) {
    return withoutConversation(list, conversation.id);
  }
  const current = list.items.find((entry) => entry.id === conversation.id);
  const merged = mergeConversation(current, conversation);
  return {
    ...list,
    items:
      current === undefined
        ? [...list.items, merged]
        : list.items.map((entry) => (entry.id === conversation.id ? merged : entry)),
  };
}

export function withoutConversation(
  list: ConversationList | undefined,
  conversationId: string,
): ConversationList | undefined {
  if (list === undefined || !list.items.some((entry) => entry.id === conversationId)) {
    return list;
  }
  return { ...list, items: list.items.filter((entry) => entry.id !== conversationId) };
}

export function spaceUnread(counts: UnreadCounts | undefined, spaceId: string): number {
  return counts?.spaces.find((entry) => entry.spaceId === spaceId)?.unreadCount ?? 0;
}

export function spaceMentions(counts: UnreadCounts | undefined, spaceId: string): number {
  return counts?.spaces.find((entry) => entry.spaceId === spaceId)?.mentionCount ?? 0;
}

// Wie viele Threads, denen die Person im Space folgt, Ungelesenes haben.
export function spaceThreads(counts: UnreadCounts | undefined, spaceId: string): number {
  return counts?.spaces.find((entry) => entry.spaceId === spaceId)?.threadCount ?? 0;
}

// Wie viele Konversationen des Space die Person stumm geschaltet hat. Ein Server vor M4 nennt die Zahl nicht; dann gilt keine.
export function spaceMuted(counts: UnreadCounts | undefined, spaceId: string): number {
  return counts?.spaces.find((entry) => entry.spaceId === spaceId)?.mutedCount ?? 0;
}

// Setzt die Zähler eines Space für Ungelesenes, Erwähnungen und stumme Konversationen (ohne Angabe bleiben die beiden letzten, wie sie sind); ein Space, den die Antwort noch nicht kannte, kommt dazu.
export function withSpaceUnread(
  counts: UnreadCounts | undefined,
  spaceId: string,
  unreadCount: number,
  mentionCount: number = spaceMentions(counts, spaceId),
  mutedCount: number = spaceMuted(counts, spaceId),
): UnreadCounts | undefined {
  if (counts === undefined) {
    return undefined;
  }
  const known = counts.spaces.some((entry) => entry.spaceId === spaceId);
  if (
    known &&
    spaceUnread(counts, spaceId) === unreadCount &&
    spaceMentions(counts, spaceId) === mentionCount &&
    spaceMuted(counts, spaceId) === mutedCount
  ) {
    return counts;
  }
  return {
    ...counts,
    spaces: known
      ? counts.spaces.map((entry) =>
          entry.spaceId === spaceId ? { ...entry, unreadCount, mentionCount, mutedCount } : entry,
        )
      : [...counts.spaces, { spaceId, unreadCount, mentionCount, threadCount: 0, mutedCount }],
  };
}
