import type { QueryClient, QueryKey } from "@tanstack/react-query";

// The cache counts alongside what arrived for a key and could not be written there: nothing was stored yet (an event for
// a history that is loading for the first time), or what is stored does not show it (a new name for a page being
// fetched).
function heardKey(queryKey: QueryKey): QueryKey {
  return ["heard", ...queryKey];
}

// Records that something changed under the key that could not be written there. The only place that counts anything
// alongside the server data (apps/web/ARCHITECTURE.md, Server data).
export function noteChange(queryClient: QueryClient, queryKey: QueryKey): void {
  queryClient.setQueryData<number>(heardKey(queryKey), (count) => (count ?? 0) + 1);
}

// The state of the cache under a key: it advances with every write, from a fetch as well as by hand, and with every
// recorded change. Whoever takes note of it before a fetch of their own sees afterwards whether the cache has learned
// something in the meantime that may be newer than the response.
export function cacheStamp(queryClient: QueryClient, queryKey: QueryKey): string {
  const state = queryClient.getQueryState(queryKey);
  // The record itself expires when nobody needs it for a long time, and then counts from the start: its timestamp tells
  // the new one from the old.
  const heard = queryClient.getQueryState(heardKey(queryKey));
  return [state?.dataUpdateCount, state?.dataUpdatedAt, heard?.dataUpdateCount, heard?.dataUpdatedAt]
    .map((part) => part ?? 0)
    .join(":");
}

// Whether someone is showing a query right now. Only then do events and fetches reload it; what merely sits in the
// cache goes stale silently.
export function isObserved(queryClient: QueryClient, queryKey: QueryKey): boolean {
  return queryClient.getQueryCache().find({ queryKey, exact: true })?.isActive() ?? false;
}

// A fetch already in flight overwrites what was just written with an older state: after it, the query counts as stale.
// Whoever shows it reloads it at once; whoever shows it only afterwards (a loader fetches it for the first time) loads
// it when it appears. `later`: whoever shows it does not reload it at once either, the caller reloads it after a delay.
export function reloadAfterFetch(
  queryClient: QueryClient,
  queryKey: QueryKey,
  { later = false }: { later?: boolean } = {},
): void {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (query === undefined || query.state.fetchStatus === "idle") {
    return;
  }
  // Only the end of the fetch resets the "stale" mark: it is therefore set afterwards, whether the fetch succeeded,
  // failed or was superseded.
  const settled = Promise.resolve(query.promise).then(
    () => undefined,
    () => undefined,
  );
  void settled.then(() =>
    queryClient.invalidateQueries(
      { queryKey, exact: true, refetchType: later ? "none" : "active" },
      { cancelRefetch: false },
    ),
  );
}

// What the server holds has changed, perhaps on another device: whoever shows the query reloads it. A fetch in flight may
// answer with what was there before: the reload then follows it, also after a first one, which a reload of its own would
// only join.
export function reloadChanged(queryClient: QueryClient, queryKey: QueryKey): void {
  if (queryClient.getQueryState(queryKey)?.fetchStatus === "idle") {
    void queryClient.invalidateQueries({ queryKey, exact: true });
  } else {
    reloadAfterFetch(queryClient, queryKey);
  }
}

// A query that nobody shows and nothing is fetching goes, instead of being shown as it was the next time.
function dropUnlessShown(queryClient: QueryClient, queryKey: QueryKey): void {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (query !== undefined && !query.isActive() && query.state.fetchStatus === "idle") {
    queryClient.removeQueries({ queryKey, exact: true });
  }
}

// For a query that must not be shown again as it was once it is out of date (a conversation's followed threads): whoever
// shows it reloads it, after a fetch in flight, whose answer may be from before; if nobody shows it, now or when the
// request ends with its view, it goes. `replace` gives up a refetch in flight instead of awaiting it: it may hang.
export function reloadShownOrDrop(
  queryClient: QueryClient,
  queryKey: QueryKey,
  { replace = false }: { replace?: boolean } = {},
): void {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (query === undefined) {
    return;
  }
  const reload = (cancelRefetch: boolean) =>
    queryClient
      .invalidateQueries({ queryKey, exact: true }, { cancelRefetch })
      .then(() => dropUnlessShown(queryClient, queryKey));
  // A first fetch cannot be replaced, and what a loader fetches for a view yet to come is left to it.
  const replaceable = replace && query.state.data !== undefined && query.isActive();
  if (query.state.fetchStatus !== "idle" && !replaceable) {
    const settled = Promise.resolve(query.promise).then(
      () => undefined,
      () => undefined,
    );
    // Several changes during one fetch share the reload that follows it.
    void settled.then(() => reload(false));
  } else if (query.isActive()) {
    void reload(replaceable);
  } else {
    queryClient.removeQueries({ queryKey, exact: true });
  }
}

// Writes what a change returned (`response`) into the cache, which stood at `stampBefore` (`cacheStamp`) when the change
// went out. A read that is under way may answer with the older state and overwrite the response when it lands: the
// query reloads after it, and the read keeps running. If nothing is under way but the cache has learned something since
// the change went out, a reload after a reconnect for example, that may be newer than the response: the query reloads.
export function adoptResponse(
  queryClient: QueryClient,
  queryKey: QueryKey,
  response: unknown,
  stampBefore: string,
): void {
  const learned = cacheStamp(queryClient, queryKey) !== stampBefore;
  const reading = queryClient.getQueryState(queryKey)?.fetchStatus === "fetching";
  queryClient.setQueryData(queryKey, response);
  if (reading) {
    reloadAfterFetch(queryClient, queryKey);
  } else if (learned) {
    void queryClient.invalidateQueries({ queryKey, exact: true });
  }
}

// Writes the record a change returned into the cache in place of a read under way, which started before the change and
// would bring back the record from before when it lands: the read is cancelled first, and the record is written at
// once. A read whose answer is already past cancelling writes it a microtask later: once the cancel has settled, the
// record goes over it again. For a record the person changes while a view loads it again on its own (a workflow after
// its next run came).
export async function adoptCancellingRead(
  queryClient: QueryClient,
  queryKey: QueryKey,
  response: unknown,
): Promise<void> {
  const cancelled = queryClient.cancelQueries({ queryKey, exact: true });
  // What the cache stores: the record, or the one it held if equal (structural sharing).
  const written = queryClient.setQueryData(queryKey, response);
  await cancelled;
  if (queryClient.getQueryData(queryKey) !== written) {
    queryClient.setQueryData(queryKey, response);
  }
}

// A query that nobody shows any more keeps only what `trim` leaves of its data. If `trim` leaves nothing (null),
// nothing of it is of use to the next view: it goes and loads fresh then.
export async function trimUnlessShown<T>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  trim: (data: T) => T | null,
): Promise<void> {
  // A fetch still in flight (a loader reloading the query for whoever comes next) writes all it fetched when it ends:
  // only then is there something to trim.
  await fetchSettled(queryClient, queryKey);
  const query = queryClient.getQueryCache().find<T>({ queryKey, exact: true });
  // Someone shows it again, or a fetch is waiting for the network.
  if (query === undefined || query.isActive() || query.state.fetchStatus !== "idle") {
    return;
  }
  const data = query.state.data;
  if (data === undefined) {
    return;
  }
  const kept = trim(data);
  if (kept === null) {
    queryClient.removeQueries({ queryKey, exact: true, type: "inactive" });
    return;
  }
  if (kept === data) {
    return;
  }
  // Writing by hand would remove a "stale" mark; the query still loads the next time it is shown.
  const stale = query.state.isInvalidated;
  queryClient.setQueryData<T>(queryKey, kept);
  if (stale) {
    void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
  }
}

// What may have changed under these prefixes without an event saying so: what nobody shows is dropped and loads fresh
// the next time it is shown; what is visible reloads. If a loader is fetching some of it right now, its fetch stays,
// because discarding would abort it, and afterwards the query counts as stale.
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

// What under the prefix was loaded, or is being loaded right now, may be out of date: it counts as stale at once, a query
// in flight once its fetch is over. Whoever shows it reloads it when `later` calls back (an event spreads its reloads
// out), after a fetch in flight: a refetch would only join a first fetch, not replace it. If it was idle at the event, a
// fetch since then that has landed brought it up to date; one in flight at the event reloads in any case. What nobody
// shows loads when it is shown next. What failed or never loaded is left to the caller.
export function reloadLaterUnder(
  queryClient: QueryClient,
  queryKey: QueryKey,
  later: (reload: () => void) => void,
): void {
  const due = queryClient
    .getQueryCache()
    .findAll({
      queryKey,
      predicate: (query) => query.state.status === "success" || query.state.fetchStatus !== "idle",
    })
    .map((query) => ({ queryKey: query.queryKey, loading: query.state.fetchStatus !== "idle" }));
  for (const { queryKey: key, loading } of due) {
    if (loading) {
      reloadAfterFetch(queryClient, key, { later: true });
    } else {
      void queryClient.invalidateQueries({ queryKey: key, exact: true, refetchType: "none" });
    }
  }
  later(() => {
    for (const { queryKey: key, loading } of due) {
      // Only a fetch that started after the event takes the stale mark away; the answer of one in flight at the event
      // may be from before it.
      void fetchSettled(queryClient, key).then(() =>
        queryClient.refetchQueries({ queryKey: key, exact: true, type: "active", ...(loading ? {} : { stale: true }) }),
      );
    }
  });
}

// The fetch currently in flight under the key. One that waits for the network does not count: nobody knows when it
// ends.
function runningFetch(queryClient: QueryClient, queryKey: QueryKey): Promise<unknown> | undefined {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  return query?.state.fetchStatus === "fetching" ? query.promise : undefined;
}

// Waits until no fetch is in flight under the key any more, whoever started it and whether anyone shows the query. If a
// second fetch supersedes the first, the second counts. The loop never waits for the same fetch twice: it ends even if
// that fetch still counts as in flight after it has ended.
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

// A write by hand removes a query's "stale" mark. If the mark stood for a reload that is still pending (nobody is
// showing the query right now, or an event's reload waits for its turn), it stays that way.
export function writeKeepingStale(queryClient: QueryClient, queryKey: QueryKey, write: () => void): void {
  const stale = queryClient.getQueryState(queryKey)?.isInvalidated ?? false;
  write();
  if (stale) {
    void queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false });
  }
}
