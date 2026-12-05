import { UNREAD_BADGE_MAX } from "../constants/chat.ts";
import type { components } from "./api/schema";

type Conversation = components["schemas"]["Conversation"];
type ConversationList = components["schemas"]["ConversationList"];
type MemberRef = components["schemas"]["MemberRef"];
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

export function unreadTotal(items: readonly Conversation[]): number {
  return items.reduce((sum, conversation) => sum + (conversation.membership?.unreadCount ?? 0), 0);
}

export function unreadBadge(count: number): string {
  return count > UNREAD_BADGE_MAX ? `${UNREAD_BADGE_MAX}+` : String(count);
}

// Ungelesen ist, was nach dem Lesestand kommt: Der Zähler wird immer aus beiden Sequenznummern gerechnet, nie fortgeschrieben.
function positioned(conversation: Conversation, lastSeq: number, lastReadSeq: number): Conversation {
  if (conversation.membership === null) {
    return { ...conversation, lastSeq };
  }
  return {
    ...conversation,
    lastSeq,
    membership: { ...conversation.membership, lastReadSeq, unreadCount: Math.max(lastSeq - lastReadSeq, 0) },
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

// Eine Nachricht mit dieser Sequenznummer gibt es: Die Konversation reicht mindestens bis dorthin. Wer sie selbst schrieb, hat bis dahin gelesen.
export function withMessageSeq(
  list: ConversationList | undefined,
  conversationId: string,
  seq: number,
  own: boolean,
): ConversationList | undefined {
  return changed(list, conversationId, (conversation) => {
    const lastSeq = Math.max(conversation.lastSeq, seq);
    const read = conversation.membership?.lastReadSeq ?? 0;
    return positioned(conversation, lastSeq, own ? Math.max(read, seq) : read);
  });
}

export type MessageCount =
  // Die Liste führt die Konversation: Sie trägt die Nachricht, und der Zähler des Space ist ihre Summe.
  | { kind: "listed"; list: ConversationList }
  // Der Liste fehlt die Konversation, obwohl nur deren Mitglieder die Nachricht hören: Die Liste ist veraltet und lädt neu.
  | { kind: "missing" }
  // Keine Liste, die zählt: Der Zähler des Space zählt selbst um so viel weiter.
  | { kind: "unlisted"; unread: number };

// Wie eine neue Nachricht in die Zähler eines Space eingeht. `list` ist seine Liste nur, solange sie jemand zeigt; eine, die bloß im Cache liegt, lädt niemand nach, und ihr kann die Konversation fehlen.
export function countMessage(
  list: ConversationList | undefined,
  conversationId: string,
  seq: number,
  own: boolean,
): MessageCount {
  if (list === undefined) {
    return { kind: "unlisted", unread: own ? 0 : 1 };
  }
  if (!list.items.some((entry) => entry.id === conversationId)) {
    return { kind: "missing" };
  }
  return { kind: "listed", list: withMessageSeq(list, conversationId, seq, own) ?? list };
}

// Der Lesestand darf auch zurückgehen: So wird eine Konversation wieder ungelesen.
export function withReadState(
  list: ConversationList | undefined,
  conversationId: string,
  lastReadSeq: number,
): ConversationList | undefined {
  return changed(list, conversationId, (conversation) => positioned(conversation, conversation.lastSeq, lastReadSeq));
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

// Setzt den Zähler eines Space; ein Space, den die Antwort noch nicht kannte, kommt dazu.
export function withSpaceUnread(
  counts: UnreadCounts | undefined,
  spaceId: string,
  unreadCount: number,
): UnreadCounts | undefined {
  if (counts === undefined) {
    return undefined;
  }
  if (spaceUnread(counts, spaceId) === unreadCount && counts.spaces.some((entry) => entry.spaceId === spaceId)) {
    return counts;
  }
  const known = counts.spaces.some((entry) => entry.spaceId === spaceId);
  return {
    ...counts,
    spaces: known
      ? counts.spaces.map((entry) => (entry.spaceId === spaceId ? { ...entry, unreadCount } : entry))
      : [...counts.spaces, { spaceId, unreadCount, mentionCount: 0, threadCount: 0 }],
  };
}
