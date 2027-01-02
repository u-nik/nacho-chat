// Those the server knows as well (docs/specification.md 3.16): the API description names them.
export const LOCALES = ["de", "en", "fr"] as const;
export type Locale = (typeof LOCALES)[number];

const FALLBACK: Locale = "en";

interface Reading {
  language: string;
  script: string | undefined;
  region: string | undefined;
}

// Every navigation and every text outside React asks for the language, always about the same few names.
const readings = new Map<string, Reading | undefined>();

// A language with the script and the region that its name leaves open; undefined for what names none.
function readAs(name: string): Reading | undefined {
  if (!readings.has(name)) {
    readings.set(name, maximized(name));
  }
  return readings.get(name);
}

function maximized(name: string): Reading | undefined {
  try {
    const tag = new Intl.Locale(name);
    // V8 has no language for the undetermined one, others name it.
    if (!tag.language || tag.language === "und") {
      return undefined;
    }
    const { language, script, region } = tag.maximize();
    return { language, script, region };
  } catch {
    return undefined;
  }
}

// The first wish for a language that is offered, by its BCP 47 name: one that is written the same way (zh-TW reads
// zh-Hant, not zh-Hans), and among several that of the same region first (pt-PT reads pt-BR only where there is no pt-PT).
// The server does the same (internal/locale), against the same examples.
export function matchLanguage<T extends string>(offered: readonly T[], wanted: readonly string[]): T | undefined {
  for (const wish of wanted) {
    const reads = readAs(wish);
    const readable = offered.filter((name) => {
      const written = readAs(name);
      return written && written.language === reads?.language && written.script === reads.script;
    });
    if (readable.length > 0) {
      return readable.find((name) => readAs(name)?.region === reads?.region) ?? readable[0];
    }
  }
  return undefined;
}

// The browser's first language that has a catalog.
export function pickLocale(languages: readonly string[]): Locale {
  return matchLanguage(LOCALES, languages) ?? FALLBACK;
}

// The language from the profile takes precedence; `auto`, a missing account and unknown values follow the browser.
export function resolveLocale(setting: string | undefined, languages: readonly string[]): Locale {
  return pickLocale(setting ? [setting, ...languages] : languages);
}
