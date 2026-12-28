import type { Schema } from "../types/index.ts";
import { canManageMember, type MemberActor } from "./permissions.ts";

// What is known of a member where their name or picture stands: a reference on a message, an entry of a list, or no more
// than ID and name. The card shows it at once and loads the rest (docs/specification.md 3.3).
export interface ProfileSubject {
  id: string;
  name: string;
  avatarUrl?: string | null | undefined;
  kind?: Schema<"MemberKind"> | undefined;
  status?: Schema<"MemberStatus"> | undefined;
  guest?: boolean | undefined;
  externalSpace?: string | null | undefined;
  customStatus?: Schema<"CustomStatus"> | undefined;
}

export interface ProfileActions {
  message: boolean;
  mention: boolean;
  edit: boolean;
  manage: boolean;
}

// What the card offers. `role` is missing until the member is loaded; `composer`: one is open where the card opened.
// Nobody writes to or mentions somebody who is not active, and bots and people of other Spaces are managed elsewhere.
export function profileActions(
  actor: MemberActor,
  member: Pick<ProfileSubject, "id" | "kind" | "status"> & { role?: Schema<"Role"> | undefined },
  composer: boolean,
): ProfileActions {
  if (member.id === actor.memberId) {
    return { message: false, mention: false, edit: true, manage: false };
  }
  const active = member.status === "active";
  const person = member.kind === "person";
  return {
    message: active,
    mention: active && composer,
    edit: false,
    manage:
      person && member.status !== "removed" && member.role !== undefined && canManageMember(actor.role, member.role),
  };
}

// How far a clock is from another one: whole hours and the minutes that remain, as in India (5:30).
export interface ClockGap {
  direction: "same" | "ahead" | "behind";
  hours: number;
  minutes: number;
}

const MINUTE_MS = 60 * 1000;

// What the clocks in a zone show at a moment, as minutes that can be subtracted from those of another zone.
function wallMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((entry) => entry.type === type)?.value);
  return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute")) / MINUTE_MS;
}

// How far the clocks in `timeZone` are from those in `own` at this moment: with daylight saving time, it changes over
// the year. null if the browser does not know one of the zones.
export function clockGap(timeZone: string, own: string, at: Date): ClockGap | null {
  try {
    const gap = wallMinutes(timeZone, at) - wallMinutes(own, at);
    const size = Math.abs(gap);
    return {
      direction: gap === 0 ? "same" : gap > 0 ? "ahead" : "behind",
      hours: Math.floor(size / 60),
      minutes: size % 60,
    };
  } catch {
    return null;
  }
}

// How long until the clocks show the next minute.
export function untilNextMinute(now: number): number {
  return MINUTE_MS - (now % MINUTE_MS);
}
