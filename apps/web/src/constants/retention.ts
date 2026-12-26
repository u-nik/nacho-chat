// The periods, in days, that the fields for the retention of messages suggest (docs/specification.md 3.35); any other
// number is typed.
export const RETENTION_SUGGESTIONS: readonly number[] = [30, 90, 180, 365, 730];

// How long Nacho's own backup still holds what was deleted, at most: with the longest retention the chart allows
// (docs/specification.md 7.4). The client does not know what an installation has set.
export const BACKUP_MAX_DAYS = 85;
