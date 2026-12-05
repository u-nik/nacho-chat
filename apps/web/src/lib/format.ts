// Ein Datum ohne Uhrzeit in der Sprache der Oberfläche; ein unlesbarer Wert bleibt sichtbar, statt zu verschwinden.
export function formatDate(locale: string, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(date);
}
