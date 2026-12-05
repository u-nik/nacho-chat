import { useQuery } from "@tanstack/react-query";
import { type Locale, resolveLocale } from "@/lib/locale";
import { accountQueries } from "@/lib/queries/account";
import type { Account } from "@/types";
import { de, type Messages } from "./de";
import { en } from "./en";

const CATALOGS: Record<Locale, Messages> = { de, en };

export type { Messages };

const selectLocale = (account: Account) => account.locale;

// Die Sprache aus dem Profil; ohne Account (abgemeldet, noch nicht geladen) und bei `auto` die des Browsers.
export function useLocale(): Locale {
  // Nur lesen: Den Account lädt die Route `_app`, hier darf kein Abruf entstehen.
  const { data } = useQuery({ ...accountQueries.current(), enabled: false, select: selectLocale });
  return resolveLocale(data, navigator.languages);
}

// Komponenten holen Texte nur hierüber.
export function useMessages(): Messages {
  return CATALOGS[useLocale()];
}

// Für Stellen außerhalb von React (Fehler-Toast des Query-Clients): Die Einstellung reicht der Aufrufer herein.
export function messagesFor(setting: string | undefined): Messages {
  return CATALOGS[resolveLocale(setting, navigator.languages)];
}
