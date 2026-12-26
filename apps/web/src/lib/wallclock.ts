import { WEEKDAYS } from "../constants/weekdays.ts";
import type { Schema } from "../types/index.ts";

// Weekdays, times of day and time zones as a person sets them and the server takes them (internal/wallclock there): for
// the schedule of a workflow and for the working hours of an account.

const TIME_OF_DAY = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

// Whether a time field holds a time, HH:MM: one that was emptied or half filled holds nothing.
export function isTimeOfDay(value: string): boolean {
  return TIME_OF_DAY.test(value);
}

// The weekdays with one day switched on or off, each once and Monday first, as the server keeps them.
export function withWeekday(weekdays: readonly Schema<"Weekday">[], day: Schema<"Weekday">, on: boolean) {
  return WEEKDAYS.filter((known) => (known === day ? on : weekdays.includes(known)));
}

// How the server spells the name of a time zone: UTC, or Area/Location as in the zone database.
const ZONE_NAME = /^(UTC|[A-Z][A-Za-z_+-]*(\/[A-Z0-9][A-Za-z0-9_+-]*)+)$/;
const ZONE_NAME_MAX_LENGTH = 64;

export function isZoneName(name: string): boolean {
  return name.length <= ZONE_NAME_MAX_LENGTH && ZONE_NAME.test(name);
}

// The zones on offer: UTC first, then those of the browser by name, and the one that is set in any case.
export function timeZoneOptions(supported: readonly string[], current: string): string[] {
  const zones = new Set([...supported.filter(isZoneName), current]);
  zones.delete("UTC");
  return ["UTC", ...[...zones].sort()];
}

interface ZonedMoment {
  equals: (other: ZonedMoment) => boolean;
}

// The part of Temporal that compares zones, where the browser has it; TypeScript does not describe it yet.
interface WithTemporal {
  Temporal?: { ZonedDateTime: new (epochNanoseconds: bigint, timeZone: string) => ZonedMoment };
}

// Whether two names mean the same zone. One zone can have two names, and browsers differ in the one they use:
// Asia/Kolkata and Asia/Calcutta. Temporal knows; a browser without it gives every zone one name of its own.
export function sameZone(one: string, other: string): boolean {
  if (one === other) {
    return true;
  }
  const { Temporal } = globalThis as WithTemporal;
  try {
    return Temporal === undefined
      ? nameHere(one) === nameHere(other)
      : new Temporal.ZonedDateTime(0n, one).equals(new Temporal.ZonedDateTime(0n, other));
  } catch {
    // The browser does not know one of them.
    return false;
  }
}

function nameHere(zone: string): string {
  return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
}
