import { useQuery } from "@tanstack/react-query";
import { type Locale, resolveLocale } from "@/lib/locale";
import { accountQueries } from "@/lib/queries/account";
import type { Account } from "@/types";
import { messages as de } from "./generated/de";
import { messages as en, type Messages } from "./generated/en";

export type { Messages };

const CATALOGS: Record<Locale, Messages> = { de, en };

const selectLocale = (account: Account) => account.locale;

// The language from the profile; without an account (signed out, not loaded yet) and with `auto`, the browser's.
export function useLocale(): Locale {
  // Read only: the route `_app` loads the account, no fetch may start here.
  const { data } = useQuery({ ...accountQueries.current(), enabled: false, select: selectLocale });
  return resolveLocale(data, navigator.languages);
}

// Components get texts only through this.
export function useMessages(): Messages {
  return CATALOGS[useLocale()];
}

// For places outside React (the query client's error toast): the caller passes the setting in.
export function messagesFor(setting: string | undefined): Messages {
  return CATALOGS[resolveLocale(setting, navigator.languages)];
}
