// Ein Datum ohne Uhrzeit in der Sprache der Oberfläche; ein unlesbarer Wert bleibt sichtbar, statt zu verschwinden.
export function formatDate(locale: string, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(date);
}

// Die Uhrzeit einer Nachricht.
export function formatTime(locale: string, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(date);
}

// Datum und Uhrzeit ausgeschrieben, für den Tooltip an der Uhrzeit.
export function formatDateTime(locale: string, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "medium" }).format(date);
}

// Eine Aufzählung in Worten: „Ada, Ben und Cy“.
export function formatList(locale: string, items: readonly string[]): string {
  return new Intl.ListFormat(locale, { type: "conjunction" }).format(items);
}

// Wann etwas zuletzt geschah: heute nur die Uhrzeit, sonst der Tag davor; das Jahr nur, wenn es nicht das laufende ist.
export function formatRecent(locale: string, iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const time = formatTime(locale, iso);
  if (startOfDay(date) === startOfDay(now)) {
    return time;
  }
  const day = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
  return `${day}, ${time}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Der Tag über den Nachrichten: „heute“ und „gestern“ in Worten, sonst das Datum mit Wochentag; das Jahr nur, wenn es nicht das laufende ist.
export function formatDay(locale: string, iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const daysAgo = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  if (daysAgo === 0 || daysAgo === 1) {
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-daysAgo, "day");
    return relative.charAt(0).toLocaleUpperCase(locale) + relative.slice(1);
  }
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}
