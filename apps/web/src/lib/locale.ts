export const LOCALES = ["de", "en"] as const;
export type Locale = (typeof LOCALES)[number];

const FALLBACK: Locale = "en";

// The browser's first language that has a catalog.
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

// The language from the profile takes precedence; `auto`, a missing account and unknown values follow the browser.
export function resolveLocale(setting: string | undefined, languages: readonly string[]): Locale {
  return LOCALES.find((locale) => locale === setting) ?? pickLocale(languages);
}
