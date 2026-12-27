import type { StatusEnd } from "../lib/custom-status.ts";

// When a status can end, in the order of the form.
export const STATUS_ENDS: readonly StatusEnd[] = ["never", "halfHour", "hour", "fourHours", "today", "week", "custom"];

export type StatusSuggestionKind = "meeting" | "commuting" | "sick" | "vacation" | "remote";

// The statuses the form offers; what they say is in the messages, in the person's language.
export const STATUS_SUGGESTIONS: readonly { kind: StatusSuggestionKind; emoji: string; end: StatusEnd }[] = [
  { kind: "meeting", emoji: "📅", end: "hour" },
  { kind: "commuting", emoji: "🚌", end: "halfHour" },
  { kind: "sick", emoji: "🤒", end: "today" },
  { kind: "vacation", emoji: "🌴", end: "never" },
  { kind: "remote", emoji: "🏡", end: "today" },
];

// What the server shows for a status without an emoji (docs/specification.md 3.13).
export const DEFAULT_EMOJI = "💬";

// How many of the statuses used last the form offers as well.
export const RECENT_STATUSES_MAX = 5;

// While a status is about to end, the page looks at the clock at least this often: a timer of the browser stands still
// while the device sleeps.
export const STATUS_CHECK_MS = 60_000;
