import type { Schema } from "../types/index.ts";

// The days of a week, Monday first, as the server names and keeps them.
export const WEEKDAYS: readonly Schema<"Weekday">[] = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];
