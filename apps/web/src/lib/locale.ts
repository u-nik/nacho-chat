export const LOCALES = ["de", "en"] as const;
export type Locale = (typeof LOCALES)[number];

const FALLBACK: Locale = "en";

// Die erste Sprache des Browsers mit Katalog; die Einstellung je Account kommt mit dem Profil und geht dann vor.
export function pickLocale(languages: readonly string[]): Locale {
  for (const language of languages) {
    const base = language.toLowerCase().split("-")[0];
    const match = LOCALES.find((locale) => locale === base);
    if (match) {
      return match;
    }
  }
  return FALLBACK;
}
