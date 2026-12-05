import type { QueryClient, QueryKey } from "@tanstack/react-query";

// Der Stand des Cache unter einem Schlüssel: Er rückt mit jedem Eintrag vor, aus einem Abruf wie von Hand. Wer ihn vor einem eigenen Abruf festhält, sieht danach, ob der Cache inzwischen etwas erfahren hat, das neuer sein kann als die Antwort.
export function cacheStamp(queryClient: QueryClient, queryKey: QueryKey): string {
  const state = queryClient.getQueryState(queryKey);
  return state === undefined ? "" : `${state.dataUpdateCount}:${state.dataUpdatedAt}`;
}

// Ob eine Abfrage gerade jemand zeigt. Nur dann laden Events und Abrufe sie nach; was bloß im Cache liegt, veraltet still.
export function isObserved(queryClient: QueryClient, queryKey: QueryKey): boolean {
  return queryClient.getQueryCache().find({ queryKey, exact: true })?.isActive() ?? false;
}

// Ein Abruf, der schon unterwegs ist, überschreibt, was eben eingetragen wurde, mit einem älteren Stand: Nach ihm wird einmal neu geladen.
export function reloadAfterFetch(queryClient: QueryClient, queryKey: QueryKey): void {
  if (queryClient.isFetching({ queryKey, exact: true }) === 0) {
    return;
  }
  void queryClient
    .refetchQueries({ queryKey, exact: true }, { cancelRefetch: false })
    .then(() => queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false }));
}
