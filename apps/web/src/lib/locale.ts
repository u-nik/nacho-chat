export const LOCALES = ["de", "en"] as const;
export type Locale = (typeof LOCALES)[number];

const FALLBACK: Locale = "en";

// Die erste Sprache des Browsers mit Katalog.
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

// Die Sprache aus dem Profil geht vor; `auto`, ein fehlender Account und unbekannte Werte folgen dem Browser.
export function resolveLocale(setting: string | undefined, languages: readonly string[]): Locale {
  return LOCALES.find((locale) => locale === setting) ?? pickLocale(languages);
}
