import { UNREAD_BADGE_MAX } from "../constants/chat.ts";
import type { components } from "./api/schema";
import { formatCalendarDay, formatList } from "./format.ts";

type Conversation = components["schemas"]["Conversation"];
type ConversationList = components["schemas"]["ConversationList"];
type Member = components["schemas"]["Member"];
type MemberRef = components["schemas"]["MemberRef"];
type NotificationLevel = components["schemas"]["NotificationLevel"];
type Space = components["schemas"]["Space"];
type UnreadCounts = components["schemas"]["UnreadCounts"];

export function isChannel(conversation: Pick<Conversation, "kind">): boolean {
  return conversation.kind === "public" || conversation.kind === "private";
}

// A person's conversation with nobody but themselves in it: everybody has one in every Space, and it stays
// (docs/specification.md 3.6).
export function isOwnChat(conversation: Pick<Conversation, "kind" | "participants">): boolean {
  return conversation.kind === "dm" && conversation.participants.length === 1;
}

// A direct message is named after the others; whoever is alone in it sees themselves.
export function otherParticipants(
  conversation: Pick<Conversation, "participants">,
  ownMemberId: string,
): readonly MemberRef[] {
  const others = conversation.participants.filter((participant) => participant.id !== ownMemberId);
  return others.length > 0 ? others : conversation.participants;
}

// The name under which a conversation appears: the channel's, for direct messages the other participants.
// `deletedAccount` stands for someone whose account is deleted, `own` marks the person's name on their own chat.
export function conversationName(
  conversation: Pick<Conversation, "kind" | "name" | "participants">,
  ownMemberId: string,
  locale: string,
  deletedAccount: string,
  own: (values: { name: string }) => string,
): string {
  if (isChannel(conversation)) {
    return conversation.name;
  }
  const names = otherParticipants(conversation, ownMemberId).map((participant) =>
    participant.name === "" ? deletedAccount : participant.name,
  );
  const name = formatList(locale, names);
  return isOwnChat(conversation) ? own({ name }) : name;
}

interface CreationTexts {
  by: (values: { channel: string; date: string; name: string }) => string;
  on: (values: { channel: string; date: string }) => string;
  // A bot's name, marked as one.
  bot: (values: { name: string }) => string;
}

// Below the start of a channel (docs/specification.md 3.16): only the day without a creator the reader sees (null).
export function creationLine(
  conversation: Pick<Conversation, "kind" | "name" | "createdAt">,
  creator: Pick<Member, "name" | "status" | "kind"> | null,
  texts: CreationTexts,
  locale: string,
  now: Date,
): string | null {
  if (!isChannel(conversation)) {
    return null;
  }
  const date = formatCalendarDay(locale, conversation.createdAt, now);
  if (creator === null || creator.status === "removed" || creator.name === "") {
    return texts.on({ channel: conversation.name, date });
  }
  const name = creator.kind === "bot" ? texts.bot({ name: creator.name }) : creator.name;
  return texts.by({ channel: conversation.name, date, name });
}

// Who of the others is no longer active in the Space: a message there does not reach that person.
export function inactiveParticipants(
  conversation: Pick<Conversation, "participants">,
  ownMemberId: string,
): readonly MemberRef[] {
  return otherParticipants(conversation, ownMemberId).filter((participant) => participant.status !== "active");
}

// The conversation that a keyboard shortcut switches to from the shown one: the next (`step` 1) or previous (-1) in the
// sidebar's order, wrapping around at the end; with `unreadOnly` only among those with something unread. Without a
// shown conversation it is the first or last. null: there is no other target.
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

// The other person in a direct message between two, as long as they are an active member of the Space: the direct
// message shows their presence. In a conversation with oneself, that is oneself. Somebody of another Space has no
// status here (docs/specification.md 3.27).
export function directPeer(
  conversation: Pick<Conversation, "kind" | "participants">,
  ownMemberId: string,
): MemberRef | undefined {
  if (conversation.kind !== "dm") {
    return undefined;
  }
  const [peer] = otherParticipants(conversation, ownMemberId);
  return peer?.status === "active" && peer.kind !== "external" ? peer : undefined;
}

// Whether a direct message between two is one with a bot: it carries the mark "Bot", also once the bot is removed and
// shows no presence any more (docs/specification.md 3.22).
export function withBot(conversation: Pick<Conversation, "kind" | "participants">, ownMemberId: string): boolean {
  if (conversation.kind !== "dm") {
    return false;
  }
  const others = otherParticipants(conversation, ownMemberId);
  return others.length === 1 && others[0]?.kind === "bot";
}

// Whether anybody there could open a self-deleting message or acknowledge one (docs/specification.md 3.7). A direct
// message keeps its people: with nobody but bots, people who have left and people of another Space, or alone, nobody ever
// will. A channel gains people.
export function reachesSomebody(
  conversation: Pick<Conversation, "kind" | "participants">,
  ownMemberId: string,
): boolean {
  return (
    isChannel(conversation) ||
    conversation.participants.some(
      ({ id, kind, status }) => id !== ownMemberId && kind === "person" && status === "active",
    )
  );
}

// Whether the person has marked the conversation with a star, for themselves alone (specification 3.24). null: there is
// nothing to mark, as they do not belong to it, or a pod of the previous release answered, which knows no stars.
export function favoriteOf(conversation: Pick<Conversation, "membership">): boolean | null {
  return conversation.membership?.favorite ?? null;
}

export interface ConversationSections {
  // The channels and direct messages with a star: they stand here and in neither of the other two.
  favorites: Conversation[];
  channels: Conversation[];
  directs: Conversation[];
}

// The sidebar: favorites, channels and direct messages each by name in the language's order; on a tie the ID decides,
// so that nothing jumps.
export function conversationSections(
  items: readonly Conversation[],
  nameOf: (conversation: Conversation) => string,
  locale: string,
): ConversationSections {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const byName = (left: Conversation, right: Conversation) =>
    collator.compare(nameOf(left), nameOf(right)) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const others = items.filter((conversation) => favoriteOf(conversation) !== true);
  return {
    favorites: items.filter((conversation) => favoriteOf(conversation) === true).sort(byName),
    channels: others.filter((conversation) => isChannel(conversation)).sort(byName),
    directs: others.filter((conversation) => !isChannel(conversation)).sort(byName),
  };
}

// Where a Space leads first: to the last opened conversation, as long as one is a member of it, otherwise to the main
// channel. A guest belongs to no main channel (`withoutMain`) and starts in the first of their channels by name.
export function startConversation(
  items: readonly Conversation[],
  lastConversationId: string | null,
  withoutMain = false,
): Conversation | null {
  const first = withoutMain
    ? items
        .filter((conversation) => isChannel(conversation) && conversation.archivedAt === null)
        .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))[0]
    : undefined;
  return (
    items.find((conversation) => conversation.id === lastConversationId) ??
    items.find((conversation) => conversation.isMain) ??
    first ??
    null
  );
}

// A conversation is muted for the member who set it that way: it does not notify and does not count toward the Space's
// unread.
export function isMuted(conversation: Pick<Conversation, "membership">): boolean {
  return conversation.membership?.notificationLevel === "muted";
}

// The unread that a conversation reports: none if it is muted. What has piled up in it shows in the conversation
// itself; its mentions keep counting separately.
export function reportedUnread(conversation: Pick<Conversation, "membership">): number {
  return isMuted(conversation) ? 0 : (conversation.membership?.unreadCount ?? 0);
}

// How much a conversation reports where only one number fits (quick switcher, shortcut to the next unread): its unread
// and, if it is muted, only the messages that mention the person.
export function reportedCount(conversation: Pick<Conversation, "membership">): number {
  return isMuted(conversation) ? (conversation.membership?.mentionCount ?? 0) : reportedUnread(conversation);
}

// What is unread in the Space. A muted conversation does not count, just as on the server; its own counter stays.
export function unreadTotal(items: readonly Conversation[]): number {
  return items.reduce((sum, conversation) => sum + reportedUnread(conversation), 0);
}

export function mutedTotal(items: readonly Conversation[]): number {
  return items.filter(isMuted).length;
}

// In how many unread messages of the person's own conversations the person is mentioned.
export function mentionTotal(items: readonly Conversation[]): number {
  return items.reduce((sum, conversation) => sum + (conversation.membership?.mentionCount ?? 0), 0);
}

export function unreadBadge(count: number): string {
  return count > UNREAD_BADGE_MAX ? `${UNREAD_BADGE_MAX}+` : String(count);
}

// The counters of an entry in the sidebar, or of a collapsed group or section there, in the order they show: what is
// unread first, then the mentions ("5 @2"); a counter at 0 does not show.
export function sidebarCounters(counts: ListCounts): (keyof ListCounts)[] {
  return (["unread", "mentions"] as const).filter((kind) => counts[kind] > 0);
}

// The sum of a Space's conversation list.
export interface ListCounts {
  unread: number;
  mentions: number;
}

export function listCounts(list: ConversationList): ListCounts {
  return { unread: unreadTotal(list.items), mentions: mentionTotal(list.items) };
}

export interface SpaceCounts extends ListCounts {
  threads: number;
}

// What a Space counts in the Space rail. For the Space shown the sum of its list applies, which events and fetches keep
// more precise than the counter of all Spaces; the threads come from that counter. A deleted Space counts nothing.
export function spaceCounts(
  space: Pick<Space, "id" | "deletion">,
  counts: UnreadCounts | undefined,
  listed: ListCounts | undefined,
): SpaceCounts {
  if (space.deletion != null) {
    return { unread: 0, mentions: 0, threads: 0 };
  }
  return {
    unread: listed?.unread ?? spaceUnread(counts, space.id),
    mentions: listed?.mentions ?? spaceMentions(counts, space.id),
    threads: spaceThreads(counts, space.id),
  };
}

// What waits in all of the person's Spaces together, each counted as the Space rail counts it; `listed` is the sum of
// the shown Space's list, `inActivity` how many mentions its "Activity" counts. That has those in threads as well: one
// through a group, in a thread the person does not follow, waits nowhere else.
export function waitingAcross(
  spaces: readonly Pick<Space, "id" | "deletion">[],
  counts: UnreadCounts | undefined,
  shownId: string | null,
  listed: ListCounts | undefined,
  inActivity = 0,
): Waiting[] {
  let unread = 0;
  let mentions = 0;
  let threads = 0;
  for (const space of spaces) {
    const counted = spaceCounts(space, counts, space.id === shownId ? listed : undefined);
    unread += counted.unread;
    mentions += space.id === shownId ? Math.max(counted.mentions, inActivity) : counted.mentions;
    threads += counted.threads;
  }
  return waitingIn(unread, threads, mentions);
}

export interface Waiting {
  // `due`: reminders of saved messages, in the Space shown.
  kind: "unread" | "threads" | "mentions" | "due";
  count: number;
}

// What is waiting in a Space, in the order its label names it. The counter next to it shows a sum; the label says what
// it consists of: a thread with new replies is not an unread message. Only what exists is named.
export function waitingIn(unread: number, threads: number, mentions: number): Waiting[] {
  const all: Waiting[] = [
    { kind: "unread", count: unread },
    { kind: "threads", count: threads },
    { kind: "mentions", count: mentions },
  ];
  return all.filter((entry) => entry.count > 0);
}

// Unread is whatever comes after the read state: the counter is always computed from both sequence numbers, never
// carried forward. Only the server knows which of these messages mention the person; the client counts new ones and
// knows that without anything unread no mention is open either.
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

// A message with this sequence number exists: the conversation reaches at least that far. Whoever wrote it has read up
// to there; one that an application wrote for them or that they wrote in a thread (`passesOnly`) says that only of
// itself, so what was unread before it stays so (specification 3.8, 3.30). `mentioned`: it mentions the person; this is
// counted once, when the message is new to the list.
export function withMessageSeq(
  list: ConversationList | undefined,
  conversationId: string,
  seq: number,
  own: boolean,
  mentioned = false,
  passesOnly = false,
): ConversationList | undefined {
  return changed(list, conversationId, (conversation) => {
    const fresh = seq > conversation.lastSeq;
    const lastSeq = Math.max(conversation.lastSeq, seq);
    const read = conversation.membership?.lastReadSeq ?? 0;
    const mentions = (conversation.membership?.mentionCount ?? 0) + (fresh && mentioned && !own ? 1 : 0);
    const passes = own && (!passesOnly || read === seq - 1);
    return positioned(conversation, lastSeq, passes ? Math.max(read, seq) : read, mentions);
  });
}

export type MessageCount =
  // The list holds the conversation: it carries the message, and the Space's counter is its sum.
  | { kind: "listed"; list: ConversationList }
  // The list lacks the conversation, although only its members hear the message: the list is stale and reloads.
  | { kind: "missing" }
  // No list that counts: the Space's counters themselves count on by that much.
  | { kind: "unlisted"; unread: number; mentions: number }
  // No list, and only the server knows whether the message counts: the Space has muted conversations, or the person's
  // own message says nothing of what is before it.
  | { kind: "uncertain" };

// How a new message enters a Space's counters. `list` is its list only while someone shows it; nobody reloads one that
// merely sits in the cache, and it may lack the conversation. `mutedInSpace`: how many conversations of the Space the
// person has muted.
export function countMessage(
  list: ConversationList | undefined,
  conversationId: string,
  seq: number,
  own: boolean,
  mentioned = false,
  mutedInSpace = 0,
  passesOnly = false,
): MessageCount {
  if (list === undefined) {
    if (own ? passesOnly : mutedInSpace > 0) {
      return { kind: "uncertain" };
    }
    return { kind: "unlisted", unread: own ? 0 : 1, mentions: !own && mentioned ? 1 : 0 };
  }
  if (!list.items.some((entry) => entry.id === conversationId)) {
    return { kind: "missing" };
  }
  return { kind: "listed", list: withMessageSeq(list, conversationId, seq, own, mentioned, passesOnly) ?? list };
}

// The read state may also go backwards: this makes a conversation unread again. The server sends `mentionCount` with
// the state; without it (a server before M3), the previous value stays.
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

// Up to where a direct message was seen: by another participant among the person's own messages, or by the person
// themselves (`memberId` null). The number only grows; where nobody learns what was seen, nothing changes.
export function withSeen(
  list: ConversationList | undefined,
  conversationId: string,
  memberId: string | null,
  lastSeenSeq: number,
): ConversationList | undefined {
  const seen = list?.items.find((entry) => entry.id === conversationId)?.membership?.seen;
  const known = memberId === null ? seen : seen?.others.find((entry) => entry.memberId === memberId);
  if (seen === undefined || (known?.lastSeenSeq ?? 0) >= lastSeenSeq) {
    return list;
  }
  const next =
    memberId === null
      ? { ...seen, lastSeenSeq }
      : { ...seen, others: [...seen.others.filter((entry) => entry !== known), { memberId, lastSeenSeq }] };
  return changed(list, conversationId, (conversation) =>
    conversation.membership === null
      ? conversation
      : { ...conversation, membership: { ...conversation.membership, seen: next } },
  );
}

// Whether something in these conversations is unread. A muted one counts here as well: marking as read empties it too.
export function hasUnread(items: readonly Pick<Conversation, "membership">[]): boolean {
  return items.some((conversation) => (conversation.membership?.unreadCount ?? 0) > 0);
}

// The list with these conversations read to the end; null: all of them.
export function withAllRead(list: ConversationList, conversationIds: readonly string[] | null): ConversationList {
  const chosen = conversationIds === null ? null : new Set(conversationIds);
  return {
    ...list,
    items: list.items.map((entry) =>
      hasUnread([entry]) && (chosen === null || chosen.has(entry.id))
        ? positioned(entry, entry.lastSeq, entry.lastSeq)
        : entry,
    ),
  };
}

// The list with what `withAllRead` read taken back, because the server refused it: `before` and `read` are the lists
// before and after. A conversation whose read state something else has set since keeps it, what has arrived since stays
// unread, and what retention has removed since stays behind everybody.
export function withReadTakenBack(
  list: ConversationList,
  before: ConversationList,
  read: ConversationList,
): ConversationList {
  const states = new Map(before.items.map((entry, index) => [entry.id, { was: entry, set: read.items[index] }]));
  return {
    ...list,
    items: list.items.map((entry) => {
      const { was, set } = states.get(entry.id) ?? {};
      if (was === set || was?.membership == null || entry.membership?.lastReadSeq !== set?.membership?.lastReadSeq) {
        return entry;
      }
      const mentions = was.membership.mentionCount + (entry.membership?.mentionCount ?? 0);
      return positioned(entry, entry.lastSeq, Math.max(was.membership.lastReadSeq, entry.expiredSeq ?? 0), mentions);
    }),
  };
}

// The level the member has chosen for a conversation, from the response to the member's own choice.
export function withNotificationLevel(
  list: ConversationList | undefined,
  conversationId: string,
  level: NotificationLevel,
): ConversationList | undefined {
  return changed(list, conversationId, (conversation) => levelled(conversation, level));
}

// Whether the member has marked a conversation with a star, once the server has taken it.
export function withFavorite(
  list: ConversationList | undefined,
  conversationId: string,
  favorite: boolean,
): ConversationList | undefined {
  return changed(list, conversationId, (conversation) => starred(conversation, favorite));
}

export function starred(conversation: Conversation, favorite: boolean): Conversation {
  if (conversation.membership === null || conversation.membership.favorite === favorite) {
    return conversation;
  }
  return { ...conversation, membership: { ...conversation.membership, favorite } };
}

// The number of pins an event names for a conversation after a change (`PinChange.pinCount`).
export function withPinCount(
  list: ConversationList | undefined,
  conversationId: string,
  count: number,
): ConversationList | undefined {
  const current = list?.items.find((entry) => entry.id === conversationId);
  if (current === undefined || pinned(current, count) === current) {
    return list;
  }
  return changed(list, conversationId, (conversation) => pinned(conversation, count));
}

// Only members see the number.
export function pinned(conversation: Conversation, count: number): Conversation {
  if (conversation.membership === null || conversation.membership.pinCount === count) {
    return conversation;
  }
  return { ...conversation, membership: { ...conversation.membership, pinCount: count } };
}

// The conversation after retention has removed its messages up to `seq` (specification 3.35): everybody is past them.
export function expired(conversation: Conversation, seq: number): Conversation {
  const expiredSeq = Math.max(conversation.expiredSeq ?? 0, seq);
  const read = Math.max(conversation.membership?.lastReadSeq ?? 0, expiredSeq);
  return positioned({ ...conversation, expiredSeq }, Math.max(conversation.lastSeq, seq), read);
}

export function withExpiry(
  list: ConversationList | undefined,
  conversationId: string,
  seq: number,
): ConversationList | undefined {
  return changed(list, conversationId, (conversation) => expired(conversation, seq));
}

export function levelled(conversation: Conversation, level: NotificationLevel): Conversation {
  if (conversation.membership === null || conversation.membership.notificationLevel === level) {
    return conversation;
  }
  return { ...conversation, membership: { ...conversation.membership, notificationLevel: level } };
}

// The newly loaded state of a conversation. What the list has learned from events in the meantime stays: a newer
// message and the read state set by the person's own sending.
export function mergeConversation(current: Conversation | undefined, next: Conversation): Conversation {
  if (current === undefined || next.membership === null) {
    return next;
  }
  const lastSeq = Math.max(current.lastSeq, next.lastSeq);
  const known = current.membership?.lastReadSeq ?? 0;
  return positioned(next, lastSeq, known > next.lastSeq ? known : next.membership.lastReadSeq);
}

// Adds a conversation to the person's own list; one the person is not a member of does not appear there.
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

// How many of the threads the person follows in the Space have something unread.
export function spaceThreads(counts: UnreadCounts | undefined, spaceId: string): number {
  return counts?.spaces.find((entry) => entry.spaceId === spaceId)?.threadCount ?? 0;
}

// Sets how many threads of a Space have something unread.
export function withSpaceThreads(
  counts: UnreadCounts | undefined,
  spaceId: string,
  threadCount: number,
): UnreadCounts | undefined {
  if (counts === undefined || spaceThreads(counts, spaceId) === threadCount) {
    return counts;
  }
  return {
    ...counts,
    spaces: counts.spaces.map((entry) => (entry.spaceId === spaceId ? { ...entry, threadCount } : entry)),
  };
}

// Whether nothing at all is unread in any Space: no message, no mention, no reply in a followed thread. Then no
// direct message and no mention can be waiting either, and the app's icon counts nothing.
export function nothingUnread(counts: UnreadCounts | undefined): boolean {
  return (
    counts?.spaces.every((entry) => entry.unreadCount === 0 && entry.mentionCount === 0 && entry.threadCount === 0) ??
    false
  );
}

// How many conversations of the Space the person has muted. A server before M4 does not send the number; then it counts
// as none.
export function spaceMuted(counts: UnreadCounts | undefined, spaceId: string): number {
  return counts?.spaces.find((entry) => entry.spaceId === spaceId)?.mutedCount ?? 0;
}

// Sets a Space's counters for unread, mentions and muted conversations (without a value, the last two stay as they
// are); a Space that the response did not know yet is added.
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
