import { LIMITS } from "../constants/limits.ts";
import { PAUSE_CHOICES, QUIET_CHECK_MS, QUIET_RETRY_MS } from "../constants/quiet.ts";
import type { components } from "./api/schema";

type Schemas = components["schemas"];
export type QuietTime = Schemas["QuietTime"];
export type PauseChoice = Schemas["PauseChoice"];
type WorkingHours = Schemas["WorkingHours"];

const DAY_MS = 24 * 60 * 60 * 1000;
export const PAUSE_MAX_MS = LIMITS.notificationPauseMaxDays * DAY_MS;

// Whether the person is not to be disturbed at this moment, by what the page last heard of the account: at `until` and
// at `beginsAt` that changes by itself. A pod of an earlier release names no quiet time.
export function isQuiet(quietTime: QuietTime | undefined, now: number): boolean {
  if (quietTime === undefined) {
    return false;
  }
  if (quietTime.until !== null) {
    return Date.parse(quietTime.until) > now;
  }
  return quietTime.beginsAt !== null && Date.parse(quietTime.beginsAt) <= now;
}

// Whether something from that moment may still make itself heard: not during a quiet time, and not afterwards if it
// began before the end of one.
export function mayDisturb(quietTime: QuietTime | undefined, at: string, now: number): boolean {
  if (isQuiet(quietTime, now)) {
    return false;
  }
  const ended = quietTime?.endedAt ?? null;
  return ended === null || Date.parse(at) > Date.parse(ended);
}

// When the quiet time changes by itself; null if it does not.
export function nextQuietChange(quietTime: QuietTime | undefined): string | null {
  return quietTime?.until ?? quietTime?.beginsAt ?? null;
}

// How long the page waits before it looks at the clock again for a change at `at`.
export function quietCheckDelay(at: number, now: number): number {
  return now >= at ? QUIET_RETRY_MS : Math.min(at - now, QUIET_CHECK_MS);
}

// Whether the account goes by the time zone of the browser, and does not know it yet: only as long as its person has
// chosen none. Not before it has a name: the first page asks for that, and saving the zone at the same moment would make
// the name one for an outdated account. A pod of an earlier release says nothing about zones.
export function followsBrowserZone(
  account: { name: string; timeZone?: string | null; timeZoneChosen?: boolean },
  zone: string,
): boolean {
  return account.name !== "" && account.timeZoneChosen === false && zone !== "" && account.timeZone !== zone;
}

// The time zone the person has chosen, if it is not the one the browser is in; otherwise null.
export function otherZone(
  account: { timeZone?: string | null; timeZoneChosen?: boolean },
  zone: string,
): string | null {
  return account.timeZoneChosen === true && account.timeZone != null && account.timeZone !== zone
    ? account.timeZone
    : null;
}

function weekdayIn(zone: string | null, now: Date): string {
  try {
    return new Intl.DateTimeFormat("en", { weekday: "long", timeZone: zone ?? "UTC" }).format(now);
  } catch {
    // The browser does not know the zone.
    return new Intl.DateTimeFormat("en", { weekday: "long" }).format(now);
  }
}

// The pauses on offer right now. The server reckons "tomorrow" and "Monday" in the time zone of the account; Monday is
// left out when it is tomorrow anyway.
export function pauseChoices(zone: string | null, now: Date): PauseChoice[] {
  const sunday = weekdayIn(zone, now) === "Sunday";
  return PAUSE_CHOICES.filter((choice) => choice !== "monday" || !sunday);
}

export type PauseProblem = "invalid" | "past" | "too_late";

// Whether a pause can end at this instant. The server checks the same bounds later, on arrival: the client is never the
// stricter one.
export function pauseProblem(at: Date | null, now: Date): PauseProblem | null {
  if (at === null || Number.isNaN(at.getTime())) {
    return "invalid";
  }
  const ahead = at.getTime() - now.getTime();
  if (ahead <= 0) {
    return "past";
  }
  return ahead > PAUSE_MAX_MS ? "too_late" : null;
}

// The latest instant at which a pause that begins now can end.
export function latestPause(now: Date): Date {
  return new Date(now.getTime() + PAUSE_MAX_MS);
}

export type HoursField = "weekdays" | "from" | "to";

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

// What is wrong with the working hours in the form, by the server's rules; off, they are not looked at.
export function hoursProblems(hours: WorkingHours): Partial<Record<HoursField, "required">> {
  if (!hours.enabled) {
    return {};
  }
  return {
    ...(hours.weekdays.length === 0 ? { weekdays: "required" } : {}),
    // A time field that was emptied or half filled holds nothing.
    ...(CLOCK.test(hours.from) ? {} : { from: "required" }),
    ...(CLOCK.test(hours.to) ? {} : { to: "required" }),
  };
}

// How a span reads where its end is not later than its beginning: it goes over midnight, or it is the whole day.
export function hoursSpan(hours: Pick<WorkingHours, "from" | "to">): "same_day" | "next_day" | "whole_day" {
  if (!CLOCK.test(hours.from) || !CLOCK.test(hours.to) || hours.from < hours.to) {
    return "same_day";
  }
  return hours.from === hours.to ? "whole_day" : "next_day";
}

// What the account menu says about being notified: the pause that runs, the time outside the working hours, or that the
// person is notified outside of them anyway; null while there is nothing to say.
export type QuietNotice = { kind: "paused" | "outside"; until: string } | { kind: "anyway" };

export function quietNotice(quietTime: QuietTime | undefined, now: number): QuietNotice | null {
  if (quietTime === undefined) {
    return null;
  }
  if (quietTime.until !== null && isQuiet(quietTime, now)) {
    return { kind: quietTime.reason === "working_hours" ? "outside" : "paused", until: quietTime.until };
  }
  return quietTime.notifyAnyway ? { kind: "anyway" } : null;
}
