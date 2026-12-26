import { LIMITS } from "../constants/limits.ts";
import { QUIET_CHECK_MS, QUIET_RETRY_MS } from "../constants/quiet.ts";
import type { components } from "./api/schema";
import { isTimeOfDay, sameZone } from "./wallclock.ts";

type Schemas = components["schemas"];
export type QuietTime = Schemas["QuietTime"];
export type PauseChoice = Schemas["PauseChoice"];
type WorkingHours = Schemas["WorkingHours"];

const DAY_MS = 24 * 60 * 60 * 1000;
export const PAUSE_MAX_MS = LIMITS.notificationPauseMaxDays * DAY_MS;

// Whether the person is not to be disturbed at this moment, by what the page last heard of the account. A quiet time
// begins by itself at `beginsAt`. It ends when the server says so, for which the page asks at `until`: the clock of the
// device may be ahead, and only the answer says what came in meanwhile. A pod of an earlier release names no quiet time.
export function isQuiet(quietTime: QuietTime | undefined, now: number): boolean {
  if (quietTime === undefined) {
    return false;
  }
  return quietTime.until !== null || (quietTime.beginsAt !== null && Date.parse(quietTime.beginsAt) <= now);
}

// Whether something from that moment came before the end of the last quiet time: it is not caught up on.
export function cameBeforeEnd(quietTime: QuietTime | undefined, at: string): boolean {
  const ended = quietTime?.endedAt ?? null;
  return ended !== null && Date.parse(at) <= Date.parse(ended);
}

// Whether something from that moment may still make itself heard: not during a quiet time, and not afterwards if it
// began before the end of one.
export function mayDisturb(quietTime: QuietTime | undefined, at: string, now: number): boolean {
  return !isQuiet(quietTime, now) && !cameBeforeEnd(quietTime, at);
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
  return (
    account.name !== "" &&
    account.timeZoneChosen === false &&
    zone !== "" &&
    (account.timeZone == null || !sameZone(account.timeZone, zone))
  );
}

// The time zone the person has chosen, if it is not the one the browser is in; otherwise null.
export function otherZone(
  account: { timeZone?: string | null; timeZoneChosen?: boolean },
  zone: string,
): string | null {
  return account.timeZoneChosen === true && account.timeZone != null && !sameZone(account.timeZone, zone)
    ? account.timeZone
    : null;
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

// What is wrong with the working hours in the form, by the server's rules; off, they are not looked at.
export function hoursProblems(hours: WorkingHours): Partial<Record<HoursField, "required">> {
  if (!hours.enabled) {
    return {};
  }
  return {
    ...(hours.weekdays.length === 0 ? { weekdays: "required" } : {}),
    ...(isTimeOfDay(hours.from) ? {} : { from: "required" }),
    ...(isTimeOfDay(hours.to) ? {} : { to: "required" }),
  };
}

// How a span reads where its end is not later than its beginning: it goes over midnight, or it is the whole day.
export function hoursSpan(hours: Pick<WorkingHours, "from" | "to">): "same_day" | "next_day" | "whole_day" {
  if (!isTimeOfDay(hours.from) || !isTimeOfDay(hours.to) || hours.from < hours.to) {
    return "same_day";
  }
  return hours.from === hours.to ? "whole_day" : "next_day";
}

// What the account menu says about being notified: the pause that runs, or the time outside the working hours; null
// while the person is notified.
export interface QuietNotice {
  kind: "paused" | "outside";
  until: string;
}

export function quietNotice(quietTime: QuietTime | undefined): QuietNotice | null {
  if (quietTime === undefined || quietTime.until === null) {
    return null;
  }
  return { kind: quietTime.reason === "working_hours" ? "outside" : "paused", until: quietTime.until };
}
