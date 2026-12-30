import { LIMITS } from "../constants/limits.ts";
import type { components } from "./api/schema";
import { dayStart } from "./search.ts";

type ScheduledMessage = components["schemas"]["ScheduledMessage"];
type ScheduledMessageList = components["schemas"]["ScheduledMessageList"];
type ScheduledFailure = components["schemas"]["ScheduledMessageFailure"];

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// How far ahead a message can be scheduled, as the server checks it on arrival (x-limits).
export const SCHEDULE_MIN_MS = LIMITS.scheduleMinSeconds * 1000;
export const SCHEDULE_MAX_MS = LIMITS.scheduleMaxDays * DAY_MS;

// The hour of the suggestions for another day.
const MORNING = 9;
const MONDAY = 1;

export type SuggestionKind = "inOneHour" | "tomorrow" | "monday";

export interface SuggestedTime {
  kind: SuggestionKind;
  at: Date;
}

// What the person can be reminded at without picking a time of their own (specification 3.31).
export type ReminderKind = "inHalfAnHour" | "inOneHour" | "inThreeHours" | "tomorrow" | "monday";

export interface ReminderTime {
  kind: ReminderKind;
  at: Date;
}

// From now on, to the minute. Counted in time that passes, not by the clock: when daylight saving time ends, an hour
// comes twice, and setting the fields of a date would pick the first of the two.
export function after(now: Date, ms: number): Date {
  return new Date(Math.floor((now.getTime() + ms) / MINUTE_MS) * MINUTE_MS);
}

// One hour from now, to the minute: the time a field offers first.
export function inOneHour(now: Date): Date {
  return after(now, HOUR_MS);
}

// Tomorrow morning and next Monday morning, in the time zone of the browser. Monday is left out when it is tomorrow
// anyway.
function mornings(now: Date): { kind: "tomorrow" | "monday"; at: Date }[] {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  // The date counts in days, not in 24 hours: across a change to daylight saving time, 9:00 stays 9:00.
  const tomorrow = new Date(year, month, day + 1, MORNING);
  const untilMonday = (MONDAY - now.getDay() + 7) % 7 || 7;
  const times: { kind: "tomorrow" | "monday"; at: Date }[] = [{ kind: "tomorrow", at: tomorrow }];
  if (untilMonday !== 1) {
    times.push({ kind: "monday", at: new Date(year, month, day + untilMonday, MORNING) });
  }
  return times;
}

// What "Send later" offers: in one hour (to the minute), tomorrow morning and next Monday morning.
export function suggestedTimes(now: Date): SuggestedTime[] {
  return [{ kind: "inOneHour", at: inOneHour(now) }, ...mornings(now)];
}

// What "Remind me" offers: in 30 minutes, one and three hours (to the minute), tomorrow morning and next Monday morning.
export function reminderTimes(now: Date): ReminderTime[] {
  return [
    { kind: "inHalfAnHour", at: after(now, 30 * MINUTE_MS) },
    { kind: "inOneHour", at: inOneHour(now) },
    { kind: "inThreeHours", at: after(now, 3 * HOUR_MS) },
    ...mornings(now),
  ];
}

export type ScheduleProblem = "invalid" | "too_soon" | "too_late";

// Whether a message can be scheduled for this instant. The server checks the same bounds later, on arrival: the client
// is never the stricter one.
export function scheduleProblem(at: Date | null, now: Date): ScheduleProblem | null {
  if (at === null || Number.isNaN(at.getTime())) {
    return "invalid";
  }
  const ahead = at.getTime() - now.getTime();
  if (ahead < SCHEDULE_MIN_MS) {
    return "too_soon";
  }
  return ahead > SCHEDULE_MAX_MS ? "too_late" : null;
}

export type EndProblem = "invalid" | "past" | "too_late";

// Whether something that begins now and lasts at most `maxMs`, a pause or a status, can end at this instant. As with a
// scheduled message, the server checks again.
export function endProblem(at: Date | null, now: Date, maxMs: number): EndProblem | null {
  if (at === null || Number.isNaN(at.getTime())) {
    return "invalid";
  }
  const ahead = at.getTime() - now.getTime();
  if (ahead <= 0) {
    return "past";
  }
  return ahead > maxMs ? "too_late" : null;
}

// The latest instant that can be scheduled from now on.
export function latestSchedule(now: Date): Date {
  return new Date(now.getTime() + SCHEDULE_MAX_MS);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

// The value of a date field (`YYYY-MM-DD`) for a day in the browser's time zone.
export function dateInputValue(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// The value of a time field (`HH:MM`) in the browser's time zone.
export function timeInputValue(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// What a date field and a time field hold.
export interface TimeDraft extends Record<string, unknown> {
  date: string;
  time: string;
}

// The fields for an instant; empty for one that is not readable.
export function timeDraft(at: Date): TimeDraft {
  return Number.isNaN(at.getTime()) ? { date: "", time: "" } : { date: dateInputValue(at), time: timeInputValue(at) };
}

const TIME_VALUE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

// The instant that a date field and a time field name in the browser's time zone; null if either is empty or names no
// day or time. A time that the clock skips when daylight saving time begins becomes the one after the gap.
export function localInstant(date: string, time: string): Date | null {
  const day = dayStart(date);
  const clock = TIME_VALUE.exec(time);
  if (day === null || clock === null) {
    return null;
  }
  const [hours, minutes, seconds] = [Number(clock[1]), Number(clock[2]), Number(clock[3] ?? "0")];
  if (hours > 23 || minutes > 59 || seconds > 59) {
    return null;
  }
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes, seconds);
}

export function draftInstant(draft: TimeDraft): Date | null {
  return localInstant(draft.date, draft.time);
}

// The instant the fields name, if a message may be scheduled for it now; otherwise null.
export function schedulableInstant(draft: TimeDraft, now: Date): Date | null {
  const at = draftInstant(draft);
  return scheduleProblem(at, now) === null ? at : null;
}

const FAILURES: readonly ScheduledFailure[] = [
  "not_member",
  "space_suspended",
  "no_access",
  "archived",
  "posting_restricted",
  "mention_not_allowed",
  "thread_gone",
  "invalid",
  "error",
];

// Why sending failed; a reason this client does not know yet counts as the general one.
export function failureOf(message: Pick<ScheduledMessage, "failure">): ScheduledFailure {
  return FAILURES.find((failure) => failure === message.failure) ?? "error";
}

export function isFailed(message: Pick<ScheduledMessage, "state">): boolean {
  return message.state === "failed";
}

export interface ScheduledCounts {
  total: number;
  failed: number;
}

// What the sidebar counts: all of the person's scheduled messages in the Space, and how many of them failed.
export function scheduledCounts(messages: readonly Pick<ScheduledMessage, "state">[]): ScheduledCounts {
  return { total: messages.length, failed: messages.filter(isFailed).length };
}

// How many of them go into this conversation, replies in its threads included.
export function scheduledIn(
  messages: readonly Pick<ScheduledMessage, "conversationId">[],
  conversationId: string,
): number {
  return messages.filter((message) => message.conversationId === conversationId).length;
}

// The order of the list as the server gives it: the next one due first, then by ID.
function bySendAt(left: ScheduledMessage, right: ScheduledMessage): number {
  const difference = Date.parse(left.sendAt) - Date.parse(right.sendAt);
  if (difference !== 0 && !Number.isNaN(difference)) {
    return difference;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

// The list with the response to an action: the entry is replaced or added in its place. A list that is not loaded
// stays that way; it loads whole when someone shows it.
export function withScheduled(
  list: ScheduledMessageList | undefined,
  message: ScheduledMessage,
): ScheduledMessageList | undefined {
  if (list === undefined) {
    return list;
  }
  const items = [...list.items.filter((entry) => entry.id !== message.id), message].sort(bySendAt);
  return { ...list, items };
}

export function withoutScheduled(list: ScheduledMessageList | undefined, id: string): ScheduledMessageList | undefined {
  if (list === undefined || !list.items.some((entry) => entry.id === id)) {
    return list;
  }
  return { ...list, items: list.items.filter((entry) => entry.id !== id) };
}

// The messages that have failed since the list's previous state, to be reported once each. A failure belongs to the
// time it was due at: a new time makes the message pending again, and failing at that time is a new failure. Without a
// previous state (the list is loaded for the first time in this tab), only what was due after `since` counts: the tab
// was open when it failed.
export function newlyFailed(
  before: readonly ScheduledMessage[] | undefined,
  after: readonly ScheduledMessage[],
  since: number,
): ScheduledMessage[] {
  return after.filter((message) => {
    if (!isFailed(message)) {
      return false;
    }
    if (before === undefined) {
      return Date.parse(message.sendAt) >= since;
    }
    return !before.some(
      (previous) => previous.id === message.id && isFailed(previous) && previous.sendAt === message.sendAt,
    );
  });
}
