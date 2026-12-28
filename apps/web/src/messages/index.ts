import { useQuery } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { type Locale, resolveLocale } from "@/lib/locale";
import { accountQueries } from "@/lib/queries/account";
import { readSessionNumber, writeSessionNumber } from "@/lib/storage";
import { RELOAD_COOLDOWN_MS } from "@/lib/version";
import type { Account } from "@/types";
import { createCatalogs } from "./catalogs";
import { loaders } from "./generated";
import type { Messages } from "./generated/en";

export type { Messages };

// Every language is a chunk of its own, so that a browser loads only the one it shows.
const catalogs = createCatalogs<Locale, Messages>(loaders);

const selectLocale = (account: Account) => account.locale;

// Loads the texts of the language from the profile and shows them; without an account and with `auto`, those of the
// browser's language. Rejects like any chunk that cannot be loaded, and the texts before stay.
export function showMessages(setting: string | undefined): Promise<void> {
  return catalogs.show(resolveLocale(setting, navigator.languages));
}

// The same for a page that shows nothing yet. If the chunk cannot be loaded, the page loads once more by itself, as the
// router has it for the chunk of a route: during a rollout, a pod of another release may have answered. Only what fails
// after that rejects.
export async function startMessages(setting: string | undefined): Promise<void> {
  try {
    await showMessages(setting);
  } catch (error) {
    const last = readSessionNumber("texts-reload-at");
    const now = Date.now();
    if (last === null || now - last >= RELOAD_COOLDOWN_MS) {
      writeSessionNumber("texts-reload-at", now);
      // Without storage nothing would end the loop.
      if (readSessionNumber("texts-reload-at") === now) {
        location.reload();
        await new Promise<never>(() => {});
      }
    }
    throw error;
  }
}

// At the root only: the texts follow the profile whenever the account is loaded or saved.
export function useProfileLanguage(): void {
  // Read only: the route `_app` loads the account, no fetch may start here.
  const { data } = useQuery({ ...accountQueries.current(), enabled: false, select: selectLocale });
  useEffect(() => {
    void showMessages(data);
  }, [data]);
}

// The language of the texts on show: the one of the profile once its texts are there.
export function useLocale(): Locale {
  return useSyncExternalStore(catalogs.subscribe, catalogs.shown);
}

// Components get texts only through this.
export function useMessages(): Messages {
  return catalogs.texts(useLocale());
}

// For places outside React (the query client's error toast): the caller passes the setting in. As long as the texts of
// that language are not there, it gets those on show.
export function messagesFor(setting: string | undefined): Messages {
  return catalogs.texts(resolveLocale(setting, navigator.languages));
}
