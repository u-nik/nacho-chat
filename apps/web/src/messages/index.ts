import { type Locale, pickLocale } from "@/lib/locale";
import { de, type Messages } from "./de";
import { en } from "./en";

const CATALOGS: Record<Locale, Messages> = { de, en };

export const locale: Locale = pickLocale(navigator.languages);

export type { Messages };

// Komponenten holen Texte nur hierüber; so kann die Sprache später je Account wechseln.
export function useMessages(): Messages {
  return CATALOGS[locale];
}
