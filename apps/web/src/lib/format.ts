// Several names or things as one list, as the language writes it: "Anna, Ben and Cleo".
export function formatList(locale: string, items: readonly string[]): string {
  return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(items);
}

// A date without time in the UI language; an unreadable value stays visible instead of disappearing.
export function formatDate(locale: string, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(date);
}

// From one day to another in short, as the language writes a period; one day alone if both are the same.
export function formatPeriod(locale: string, from: string, to: string): string {
  const [start, end] = [new Date(from), new Date(to)];
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return `${from} – ${to}`;
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).formatRange(start, end);
}

// The time of a message.
export function formatTime(locale: string, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(date);
}

// The time of day that the clocks in a time zone show at a moment.
export function formatTimeIn(locale: string, at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }).format(at);
}

// Date and time written out, for the tooltip on the time.
export function formatDateTime(locale: string, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "medium" }).format(date);
}

// Date and time in short, for something from any other day than what stands around it.
export function formatMoment(locale: string, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

// How long something took: below a second in milliseconds, from then on in seconds with one decimal.
export function formatDuration(locale: string, ms: number): string {
  if (ms < 1000) {
    return new Intl.NumberFormat(locale, { style: "unit", unit: "millisecond", unitDisplay: "short" }).format(ms);
  }
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "second",
    unitDisplay: "short",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(ms / 1000);
}

// When something last happened: today only the time, otherwise with the day before it; the year only if it is not the
// current one.
export function formatRecent(locale: string, iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const time = formatTime(locale, iso);
  return startOfDay(date) === startOfDay(now) ? time : `${shortDay(locale, date, now)}, ${time}`;
}

// The same where there is room for one of them only: today the time, otherwise the day.
export function formatRecentShort(locale: string, iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return startOfDay(date) === startOfDay(now) ? formatTime(locale, iso) : shortDay(locale, date, now);
}

function shortDay(locale: string, date: Date, now: Date): string {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

// Text that begins a line of its own. Many languages write the names of days small ("lundi 4 mars"), and Intl does not
// know where they stand.
export function atLineStart(locale: string, text: string): string {
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

const DAY_MS = 24 * 60 * 60 * 1000;

// The day above the messages: "today" and "yesterday" in words, otherwise the date with weekday; the year only if it is
// not the current one.
export function formatDay(locale: string, iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const daysAgo = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  if (daysAgo === 0 || daysAgo === 1) {
    return atLineStart(locale, new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-daysAgo, "day"));
  }
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

// A day inside a sentence, without the weekday ("2. Dezember"); the year only if it is not the current one.
export function formatCalendarDay(locale: string, iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

// When something is due, inside a sentence: yesterday, today and tomorrow in words, otherwise with weekday and date; the
// year only if it is not the current one. Always with the time.
export function formatDue(locale: string, iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const time = formatTime(locale, iso);
  const days = Math.round((startOfDay(date) - startOfDay(now)) / DAY_MS);
  if (Math.abs(days) <= 1) {
    return `${new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day")}, ${time}`;
  }
  const day = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
  return `${day}, ${time}`;
}

// Until when something lasts, inside a sentence: today only the time, otherwise as something due.
export function formatUntil(locale: string, iso: string, now: Date): string {
  const date = new Date(iso);
  return startOfDay(date) === startOfDay(now) ? formatTime(locale, iso) : formatDue(locale, iso, now);
}

// A time of day (`HH:MM`) as the language writes it.
export function formatClock(locale: string, clock: string): string {
  const [hours, minutes] = clock.split(":").map(Number);
  // Any day will do, as long as no clock is changed on it.
  const date = new Date(Date.UTC(2000, 0, 1, hours, minutes));
  if (Number.isNaN(date.getTime())) {
    return clock;
  }
  return new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: "UTC" }).format(date);
}

// The name of the weekday, written out.
export function formatWeekday(locale: string, date: Date): string {
  return new Intl.DateTimeFormat(locale, { weekday: "long" }).format(date);
}

// The browser's time zone by its name (such as Europe/Berlin): the times that the person picks count in it.
export function timeZoneName(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}
