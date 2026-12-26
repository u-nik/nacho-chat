import { LIMITS } from "../constants/limits.ts";
import type { components } from "./api/schema";
import { isChannel } from "./conversations.ts";
import type { History } from "./messages.ts";
import { parseIntegerInRange } from "./numbers.ts";

type Schemas = components["schemas"];
type Message = Schemas["Message"];
type RetentionPeriod = Schemas["RetentionPeriod"];
type ConversationRetention = Schemas["ConversationRetention"];

// For how long messages are kept, as it applies at a moment: `days` after which one is deleted (null: never), and a
// shorter period that is set and waits (specification 3.35).
export type KeptFor = RetentionPeriod;

const FOREVER: KeptFor = { days: null, next: null };

function isOver(from: string, now: number): boolean {
  return Date.parse(from) <= now;
}

// A period of the Space as it applies at `now`: what waited until then has begun, although nothing says so.
export function periodAt(period: RetentionPeriod | undefined, now: number): KeptFor {
  if (period === undefined) {
    return FOREVER;
  }
  return period.next !== null && isOver(period.next.from, now) ? { days: period.next.days, next: null } : period;
}

// The same for a channel, with what it has set for itself (null or missing: nothing) next to what the Space sets for
// its channels. One that follows the Space again from a moment on takes the period the Space has by then.
export function channelPeriodAt(
  own: ConversationRetention | null | undefined,
  space: RetentionPeriod | undefined,
  now: number,
): KeptFor {
  if (own == null) {
    return periodAt(space, now);
  }
  const { days, next } = own;
  if (next === null) {
    return { days, next: null };
  }
  if (isOver(next.from, now)) {
    return next.own ? { days: next.days, next: null } : periodAt(space, now);
  }
  const then = next.own ? next.days : periodAt(space, Date.parse(next.from)).days;
  return { days, next: { days: then, from: next.from } };
}

// For how long a conversation keeps its messages at `now`.
export function keptFor(
  space: Pick<Schemas["Space"], "retention">,
  conversation: Pick<Schemas["Conversation"], "kind" | "retention">,
  now: number,
): KeptFor {
  return isChannel(conversation)
    ? channelPeriodAt(conversation.retention, space.retention?.channels, now)
    : periodAt(space.retention?.directMessages, now);
}

// Whether `days` deletes sooner than `other`; null is never. Such a change waits, any other applies at once.
export function isShorter(days: number | null, other: number | null): boolean {
  return days !== null && (other === null || days < other);
}

// A period as its field in a form holds it: `forever`, `space` for a channel that follows the Space, otherwise the
// number of days as it was typed.
export type PeriodInput = string;

export const FOREVER_INPUT = "forever";
export const SPACE_INPUT = "space";

export interface PeriodChoice {
  // false: the channel follows the Space.
  own: boolean;
  days: number | null;
}

// What is set for the channels or the direct messages of a Space: a period that waits, otherwise the one that applies.
export function spaceInput(period: RetentionPeriod | undefined): PeriodInput {
  return inputOf(period?.next == null ? (period?.days ?? null) : period.next.days);
}

export function channelInput(own: ConversationRetention | null | undefined): PeriodInput {
  if (own == null || own.next?.own === false) {
    return SPACE_INPUT;
  }
  return inputOf(own.next === null ? own.days : own.next.days);
}

export function inputOf(days: number | null): PeriodInput {
  return days === null ? FOREVER_INPUT : String(days);
}

// What the field stands for; null if it is no period.
export function parsePeriod(input: PeriodInput): PeriodChoice | null {
  if (input === FOREVER_INPUT || input === SPACE_INPUT) {
    return { own: input === FOREVER_INPUT, days: null };
  }
  const days = parseIntegerInRange(input, 1, LIMITS.retentionMaxDays);
  return days === null ? null : { own: true, days };
}

// Whether a change of the channel's own waits, which can be taken back there. One of the Space is taken back in its
// settings.
export function isOwnChangeAhead(own: ConversationRetention | null | undefined, now: number): boolean {
  return own?.next != null && !isOver(own.next.from, now);
}

// What a channel had before the change that waits, to take that back: a period of its own, or that it follows the Space.
export function choiceBefore({ own, days }: ConversationRetention): PeriodChoice {
  return own ? { own, days } : { own, days: null };
}

// After how many days a channel deletes once `choice` applies. One that returns to the Space also takes what waits there;
// taking back a period of its own that never applied is no return.
export function daysOf(
  choice: PeriodChoice,
  own: ConversationRetention | null | undefined,
  space: KeptFor,
  now: number,
): number | null {
  if (choice.own) {
    return choice.days;
  }
  const applies = own?.next != null && isOver(own.next.from, now) ? own.next : own;
  return applies?.own === true && space.next !== null ? space.next.days : space.days;
}

export function isSaidUntil(at: string, until: string): boolean {
  return Date.parse(at) <= Date.parse(until);
}

// What is left of a message after retention has removed everything said up to `until`: itself, a placeholder if its
// thread goes on with a younger reply, or nothing (null). The entry of a call that still runs stays as well.
export function afterExpiry(message: Message, until: string): Message | null {
  if (!isSaidUntil(message.createdAt, until) || (message.call != null && message.call.endedAt === null)) {
    return message;
  }
  if (message.threadRootId !== null || message.thread === null || isSaidUntil(message.thread.lastReplyAt, until)) {
    return null;
  }
  if (message.deletedAt !== null) {
    return message;
  }
  return {
    ...message,
    body: "",
    mentions: [],
    mentionsAll: false,
    groupMentions: [],
    customEmoji: [],
    reactions: [],
    attachments: [],
    previews: [],
    label: null,
    via: null,
    pinned: null,
    actions: null,
    call: null,
    forwarded: null,
    deletedAt: until,
  };
}

export interface Expired {
  // The same object if nothing of it is gone.
  history: History;
  // Threads in it go on without some of their replies, or it names a message that may be gone: what is left of that,
  // only the server says.
  open: boolean;
}

// A section of a history or a thread after retention has removed everything said up to `until`. Pages with nothing left
// go: whether there is more before the first one, loading says.
export function withoutExpired(history: History, until: string): Expired {
  let open = false;
  let gone = false;
  const pages = history.pages.map((page) => {
    const items = page.items.flatMap((message) => {
      const left = afterExpiry(message, until);
      if (left !== null && isSaidUntil(left.createdAt, until) && left.thread !== null) {
        open = true;
      }
      if (left?.conversationPlace != null && left.conversationPlace.root.deletedAt === null) {
        open = true;
      }
      gone ||= left !== message;
      return left === null ? [] : [left];
    });
    return { ...page, items };
  });
  if (!gone) {
    return { history, open };
  }
  const kept = pages.map((page) => page.items.length > 0);
  if (!kept.includes(true)) {
    return { history: { pages: pages.slice(-1), pageParams: history.pageParams.slice(-1) }, open };
  }
  return {
    history: {
      pages: pages.filter((_page, index) => kept[index]),
      pageParams: history.pageParams.filter((_param, index) => kept[index]),
    },
    open,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Whether data from the cache shows a message of the conversation that retention has removed with everything said up to
// `until`: pinned, saved, found, in the activity, as the start of a thread.
export function showsExpired(value: unknown, conversationId: string, until: string): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => showsExpired(item, conversationId, until));
  }
  if (!isRecord(value)) {
    return false;
  }
  if (value.conversationId === conversationId && typeof value.createdAt === "string" && typeof value.seq === "number") {
    return isSaidUntil(value.createdAt, until);
  }
  return Object.values(value).some((item) => showsExpired(item, conversationId, until));
}
