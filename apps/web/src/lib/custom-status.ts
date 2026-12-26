import { DEFAULT_EMOJI, RECENT_STATUSES_MAX, STATUS_CHECK_MS, STATUS_ENDS } from "../constants/custom-status.ts";
import { LIMITS } from "../constants/limits.ts";
import type { components } from "./api/schema";
import {
  after,
  draftInstant,
  type EndProblem,
  endProblem,
  inOneHour,
  type TimeDraft,
  timeDraft,
} from "./scheduling.ts";
import { lengthOf, trimSpace } from "./text.ts";

type CustomStatus = components["schemas"]["CustomStatus"];
type CustomStatusUpdate = components["schemas"]["CustomStatusUpdate"];

// The status a member gives themselves (docs/specification.md 3.13): when it ends, how long it shows and what its form
// holds.

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MONDAY = 1;

// What the form offers as an end; `custom` is a day and a time of the person's own.
export type StatusEnd = "never" | "halfHour" | "hour" | "fourHours" | "today" | "week" | "custom";

// The status for as long as it lasts. The server returns none whose end has come; what the page holds may be older.
export function shownStatus(status: CustomStatus | null | undefined, now: number): CustomStatus | null {
  if (status == null) {
    return null;
  }
  return status.expiresAt !== null && Date.parse(status.expiresAt) <= now ? null : status;
}

// How long the page waits before it looks at the clock again for a status that ends at `end`.
export function statusCheckDelay(end: number, now: number): number {
  return Math.min(Math.max(end - now, 0), STATUS_CHECK_MS);
}

// The instant at which a status ends that is set now, in the time zone of the browser; null without an end, and for a
// time of one's own that is none. "Today" and "this week" last until midnight, the week until that before Monday.
export function statusEndsAt(end: StatusEnd, time: TimeDraft, now: Date): Date | null {
  // The date counts in days, not in 24 hours: midnight stays midnight across a change to daylight saving time.
  const midnight = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  switch (end) {
    case "never":
      return null;
    case "halfHour":
      return after(now, 30 * MINUTE_MS);
    case "hour":
      return inOneHour(now);
    case "fourHours":
      return after(now, 4 * HOUR_MS);
    case "today":
      return midnight(1);
    case "week":
      return midnight((MONDAY - now.getDay() + 7) % 7 || 7);
    case "custom":
      return draftInstant(time);
  }
}

// The latest instant at which a status that is set now can end.
export function latestStatusEnd(now: Date): Date {
  return new Date(now.getTime() + LIMITS.customStatusMaxDays * DAY_MS);
}

// How the end of a status reads: `midnight` ends today, `day` ends another day (`at` lies in it), `time` is anything
// else.
export interface ShownEnding {
  kind: "time" | "midnight" | "day";
  at: string;
}

export function statusEnding(expiresAt: string, now: Date): ShownEnding {
  const end = new Date(expiresAt);
  if (end.getHours() !== 0 || end.getMinutes() !== 0 || end.getSeconds() !== 0) {
    return { kind: "time", at: expiresAt };
  }
  const day = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
  const today = day.toDateString() === now.toDateString();
  return { kind: today ? "midnight" : "day", at: day.toISOString() };
}

// What the form holds.
export interface StatusDraft {
  // An emoji of Unicode or the token of one of the Space; empty without one.
  emoji: string;
  text: string;
  end: StatusEnd;
  // The day and the time, for the end `custom`.
  time: TimeDraft;
  // The notifications pause until the status ends.
  pause: boolean;
}

// The form for the status the member has, with the end it has; empty without one.
export function statusDraft(status: CustomStatus | null, pausing: boolean, now: Date): StatusDraft {
  const end = status?.expiresAt ?? null;
  return {
    emoji: status?.emoji ?? "",
    text: status?.text ?? "",
    end: end === null ? "never" : "custom",
    time: timeDraft(end === null ? inOneHour(now) : new Date(end)),
    pause: pausing && end !== null,
  };
}

// What a suggestion or a status used before fills the form with.
export interface StatusOffer {
  emoji: string;
  text: string;
  end: StatusEnd;
}

export function withOffer(draft: StatusDraft, offer: StatusOffer, now: Date): StatusDraft {
  return {
    ...draft,
    emoji: offer.emoji,
    text: offer.text,
    end: offer.end,
    time: offer.end === "custom" ? timeDraft(inOneHour(now)) : draft.time,
    pause: draft.pause && offer.end !== "never",
  };
}

export interface StatusProblems {
  text: "required" | "too_long" | null;
  end: EndProblem | null;
}

// What is wrong with the form, by the server's rules. `kept`: the end the member's status has already, which stays as it
// is as long as nobody changes it.
export function statusProblems(draft: StatusDraft, kept: Date | null, now: Date): StatusProblems {
  const text = trimSpace(draft.text);
  const missing = text === "" && draft.emoji === "";
  const at = kept ?? statusEndsAt(draft.end, draft.time, now);
  return {
    text: missing ? "required" : lengthOf(text) > LIMITS.customStatusLength ? "too_long" : null,
    end: draft.end === "never" ? null : endProblem(at, now, LIMITS.customStatusMaxDays * DAY_MS),
  };
}

// The request for what the form holds.
export function statusUpdate(draft: StatusDraft, kept: Date | null, now: Date): CustomStatusUpdate {
  const at = kept ?? statusEndsAt(draft.end, draft.time, now);
  return {
    emoji: draft.emoji,
    text: trimSpace(draft.text),
    expiresAt: at?.toISOString() ?? null,
    pauseNotifications: draft.pause && at !== null,
  };
}

function isOffer(value: unknown): value is StatusOffer {
  return (
    typeof value === "object" &&
    value !== null &&
    "emoji" in value &&
    "text" in value &&
    "end" in value &&
    typeof value.emoji === "string" &&
    typeof value.text === "string" &&
    (value.emoji !== "" || value.text !== "") &&
    lengthOf(value.text) <= LIMITS.customStatusLength &&
    STATUS_ENDS.some((end) => end === value.end)
  );
}

// The statuses used last, as this device keeps them (`recent-statuses:<spaceId>`), the latest first. Nobody has checked
// what is stored there: what cannot be read counts as none.
export function readRecentStatuses(stored: string | null): StatusOffer[] {
  try {
    const value: unknown = JSON.parse(stored ?? "[]");
    return Array.isArray(value)
      ? value
          .filter(isOffer)
          .slice(0, RECENT_STATUSES_MAX)
          .map(({ emoji, text, end }) => ({ emoji, text, end }))
      : [];
  } catch {
    return [];
  }
}

// Whether two offers put the same next to a name: without an emoji, that is the usual one.
export function sameLook(left: Omit<StatusOffer, "end">, right: Omit<StatusOffer, "end">): boolean {
  return (left.emoji || DEFAULT_EMOJI) === (right.emoji || DEFAULT_EMOJI) && left.text === right.text;
}

// Whether the form holds just what the offer fills it with; an empty form holds none.
export function holdsOffer(draft: StatusDraft, offer: StatusOffer): boolean {
  return (draft.emoji !== "" || draft.text !== "") && sameLook(draft, offer) && draft.end === offer.end;
}

// The list with a status that was just used in front, each of them once.
export function withRecentStatus(recent: readonly StatusOffer[], used: StatusOffer): StatusOffer[] {
  return [used, ...recent.filter((offer) => !sameLook(offer, used))].slice(0, RECENT_STATUSES_MAX);
}
