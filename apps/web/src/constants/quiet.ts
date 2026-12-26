import type { Schema } from "../types/index.ts";

// The pauses the application offers, as the server names them, from short to long.
export const PAUSE_CHOICES: readonly Schema<"PauseChoice">[] = [
  "thirty_minutes",
  "one_hour",
  "two_hours",
  "tomorrow",
  "monday",
];

// While a pause or the working hours are about to begin or end, the page looks at the clock at least this often: a timer
// of the browser stands still while the device sleeps.
export const QUIET_CHECK_MS = 60_000;
// How often it asks again where the server's clock is behind that of the device, and the time has not changed there yet.
export const QUIET_RETRY_MS = 30_000;
