import type { QueryClient, QueryKey } from "@tanstack/react-query";

// Was zu einem Schlüssel eintraf, während dort noch nichts lag (ein Event zu einem Verlauf, der gerade zum ersten Mal lädt), zählt der Cache daneben mit.
function heardKey(queryKey: QueryKey): QueryKey {
  return ["heard", ...queryKey];
}

// Merkt vor, dass sich unter dem Schlüssel etwas geändert hat, das sich dort nicht eintragen ließ. Die einzige Stelle, die neben den Serverdaten etwas mitzählt (AGENTS.md, Datenfluss).
export function noteChange(queryClient: QueryClient, queryKey: QueryKey): void {
  queryClient.setQueryData<number>(heardKey(queryKey), (count) => (count ?? 0) + 1);
}

// Der Stand des Cache unter einem Schlüssel: Er rückt mit jedem Eintrag vor, aus einem Abruf wie von Hand, und mit jeder vorgemerkten Änderung. Wer ihn vor einem eigenen Abruf festhält, sieht danach, ob der Cache inzwischen etwas erfahren hat, das neuer sein kann als die Antwort.
export function cacheStamp(queryClient: QueryClient, queryKey: QueryKey): string {
  const state = queryClient.getQueryState(queryKey);
  // Der Vermerk selbst verfällt, wenn ihn lange niemand braucht, und zählt dann von vorn: Sein Zeitpunkt unterscheidet den neuen vom alten.
  const heard = queryClient.getQueryState(heardKey(queryKey));
  return [state?.dataUpdateCount, state?.dataUpdatedAt, heard?.dataUpdateCount, heard?.dataUpdatedAt]
    .map((part) => part ?? 0)
    .join(":");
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

// Was sich unter diesen Präfixen geändert haben kann, ohne dass ein Event es sagt: Was niemand zeigt, fällt weg und lädt beim nächsten Zeigen frisch; was zu sehen ist, lädt neu. Holt ein Loader gerade etwas davon, bleibt sein Abruf, denn verworfen bräche er ab, und danach gilt die Abfrage als veraltet.
export function reloadUnder(queryClient: QueryClient, prefixes: readonly QueryKey[]): void {
  for (const queryKey of prefixes) {
    for (const query of queryClient.getQueryCache().findAll({ queryKey, type: "inactive" })) {
      if (query.state.fetchStatus === "idle") {
        queryClient.removeQueries({ queryKey: query.queryKey, exact: true });
      } else {
        reloadAfterFetch(queryClient, query.queryKey);
      }
    }
    void queryClient.invalidateQueries({ queryKey });
  }
}

// Der Abruf, der unter dem Schlüssel gerade unterwegs ist. Einer, der auf das Netz wartet, zählt nicht: Wann er endet, weiß niemand.
function runningFetch(queryClient: QueryClient, queryKey: QueryKey): Promise<unknown> | undefined {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  return query?.state.fetchStatus === "fetching" ? query.promise : undefined;
}

// Wartet, bis unter dem Schlüssel kein Abruf mehr unterwegs ist, wer ihn auch begonnen hat und ob ihn jemand zeigt. Löst ein zweiter den ersten ab, zählt der zweite. Auf denselben Abruf wartet die Schleife nie zweimal: Sie endet, auch wenn er nach seinem Ende noch als unterwegs gilt.
export async function fetchSettled(queryClient: QueryClient, queryKey: QueryKey): Promise<void> {
  let awaited: Promise<unknown> | undefined;
  let running = runningFetch(queryClient, queryKey);
  while (running !== undefined && running !== awaited) {
    await running.then(
      () => undefined,
      () => undefined,
    );
    awaited = running;
    running = runningFetch(queryClient, queryKey);
  }
}
