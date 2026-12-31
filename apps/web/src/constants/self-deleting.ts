import type { components } from "../lib/api/schema";

export type ReadableSeconds = components["schemas"]["ReadableSeconds"];

// For how long whoever opens a self-deleting message can read it (specification 3.7), in the order of the menu.
export const READABLE_TIMES = [60, 600, 3600, 86_400] as const satisfies readonly ReadableSeconds[];
// The name of each time in the message catalogs.
export const READABLE_NAMES = {
  60: "minute",
  600: "tenMinutes",
  3600: "hour",
  86400: "day",
} as const satisfies Record<ReadableSeconds, string>;
// The time the menu suggests.
export const READABLE_SUGGESTED: ReadableSeconds = 600;

// How long before the end screen readers hear that it is near.
export const LAST_CALL_MS = 20_000;
