import type { QueryClient, QueryKey } from "@tanstack/react-query";

// Was zu einem Schlüssel eintraf, während dort noch nichts lag (ein Event zu einem Verlauf, der gerade zum ersten Mal lädt), zählt der Cache daneben mit.
function heardKey(queryKey: QueryKey): QueryKey {
  return ["heard", ...queryKey];
}

// Merkt vor, dass sich unter dem Schlüssel etwas geändert hat, das sich dort nicht eintragen ließ.
export function noteChange(queryClient: QueryClient, queryKey: QueryKey): void {
  queryClient.setQueryData<number>(heardKey(queryKey), (count) => (count ?? 0) + 1);
}

// Der Stand des Cache unter einem Schlüssel: Er rückt mit jedem Eintrag vor, aus einem Abruf wie von Hand, und mit jeder vorgemerkten Änderung. Wer ihn vor einem eigenen Abruf festhält, sieht danach, ob der Cache inzwischen etwas erfahren hat, das neuer sein kann als die Antwort.
export function cacheStamp(queryClient: QueryClient, queryKey: QueryKey): string {
  const state = queryClient.getQueryState(queryKey);
  const heard = queryClient.getQueryData<number>(heardKey(queryKey)) ?? 0;
  return `${state?.dataUpdateCount ?? 0}:${state?.dataUpdatedAt ?? 0}:${heard}`;
}

// Ob eine Abfrage gerade jemand zeigt. Nur dann laden Events und Abrufe sie nach; was bloß im Cache liegt, veraltet still.
export function isObserved(queryClient: QueryClient, queryKey: QueryKey): boolean {
  return queryClient.getQueryCache().find({ queryKey, exact: true })?.isActive() ?? false;
}

// Ein Abruf, der schon unterwegs ist, überschreibt, was eben eingetragen wurde, mit einem älteren Stand: Nach ihm gilt die Abfrage als veraltet. Wer sie zeigt, lädt sie sofort neu; wer sie erst danach zeigt (ein Loader holt sie zum ersten Mal), lädt sie beim Erscheinen.
export function reloadAfterFetch(queryClient: QueryClient, queryKey: QueryKey): void {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (query === undefined || query.state.fetchStatus === "idle") {
    return;
  }
  // Die Marke „veraltet“ setzt erst das Ende des Abrufs zurück: Gesetzt wird sie deshalb danach, ob er gelang, scheiterte oder abgelöst wurde.
  const settled = Promise.resolve(query.promise).then(
    () => undefined,
    () => undefined,
  );
  void settled.then(() => queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false }));
}
